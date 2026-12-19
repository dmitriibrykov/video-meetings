import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { PreviewState } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../../storage/storage.service.js';
import { previewKeyFor, thumbnailKeyFor } from './preview-key.js';
import { PreviewGenerator, UnrenderableFileError, type PreviewJob } from './preview-generator.js';

/** Jobs one process runs at once; rendering PDFs and video frames is CPU-heavy. */
export const PREVIEW_CONCURRENCY = 2;
/** How long a claimed job belongs to its worker. A job of a crashed process is retried after it. */
export const PREVIEW_LEASE_MS = 2 * 60 * 1000;
/** A job that takes longer is aborted (its child process killed) and counts as a failed attempt. */
export const PREVIEW_TIMEOUT_MS = 60 * 1000;
/** After this many attempts a file's preview is `failed`. */
export const PREVIEW_MAX_ATTEMPTS = 3;
/** Fallback for `kick()`: also picks up jobs whose lease expired (e.g. after a restart). */
export const PREVIEW_POLL_MS = 10 * 1000;
/** Wait before retrying a failed attempt. */
export const PREVIEW_RETRY_DELAY_MS = 10 * 1000;

const PREVIEW_MIME_TYPE = 'image/webp';

/**
 * Generates previews in the background. The `meeting_files` row is the job: an uploaded file with
 * `previewState = pending` waits for a preview, and a lease (`preview_lease_until`) marks who
 * works on it, so several api instances never take the same file and a job that was running when
 * its process died is claimed again once the lease expires. Jobs start right after an upload
 * completes (`kick()`), and a poll every few seconds is the fallback. Every file ends in `ready`,
 * `unsupported` or `failed`.
 */
@Injectable()
export class PreviewWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PreviewWorker.name);
  private running = 0;
  private claiming = false;
  /** A kick arrived while claiming: claim once more afterwards. */
  private kicked = false;
  private stopped = false;
  private readonly controllers = new Set<AbortController>();
  /** Running jobs, so shutdown can wait for them. */
  private readonly jobs = new Set<Promise<void>>();
  /** Jobs stopped by the shutdown, to hand back before the database disconnects. */
  private readonly interrupted = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly generator: PreviewGenerator,
  ) {}

  onApplicationBootstrap(): void {
    this.kick();
  }

  /**
   * Stops claiming, aborts running jobs (no child process outlives the api), waits for them and
   * hands their rows back: the lease is cleared and the interrupted attempt not counted, so the
   * next start of the api (or another instance) runs them at once. Nest destroys this module
   * before the global Prisma and the imported storage modules, so both are still connected here.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    for (const controller of this.controllers) controller.abort();
    await Promise.allSettled(this.jobs);
    if (this.interrupted.size === 0) return;
    try {
      await this.prisma.meetingFile.updateMany({
        where: { id: { in: [...this.interrupted] }, previewState: 'pending' },
        data: { previewLeaseUntil: null, previewAttempts: { decrement: 1 } },
      });
    } catch (error) {
      // Their leases expire on their own; only the attempt stays counted.
      this.logger.warn(`Could not release interrupted preview jobs: ${String(error)}`);
    }
  }

  /** Starts pending jobs if a slot is free. Never throws and never blocks the caller. */
  kick(): void {
    this.fill().catch((error: unknown) => {
      this.logger.error(`Claiming preview jobs failed: ${String(error)}`);
    });
  }

  @Interval(PREVIEW_POLL_MS)
  async poll(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.failExhausted();
      await this.fill();
    } catch (error) {
      // The next tick tries again; a failing poll must not crash the api.
      this.logger.error(`Polling preview jobs failed: ${String(error)}`);
    }
  }

  /** Jobs currently running in this process (for tests and logs). */
  get activeJobs(): number {
    return this.running;
  }

  private async fill(): Promise<void> {
    if (this.claiming) {
      this.kicked = true;
      return;
    }
    this.claiming = true;
    try {
      do {
        this.kicked = false;
        while (!this.stopped && this.running < PREVIEW_CONCURRENCY) {
          const jobs = await this.claim(PREVIEW_CONCURRENCY - this.running);
          if (jobs.length === 0) break;
          for (const job of jobs) this.start(job);
        }
      } while (this.kicked && !this.stopped);
    } finally {
      this.claiming = false;
    }
  }

  /**
   * Takes up to `limit` waiting jobs in one statement: `SKIP LOCKED` keeps concurrent claims (other
   * instances) off the same rows, and the lease keeps them off until this worker is done.
   */
  private claim(limit: number): Promise<PreviewJob[]> {
    // Times come from here, not from SQL now(): the columns are timestamps without a time zone that
    // Prisma writes in UTC, and now() would be read in the session's time zone.
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + PREVIEW_LEASE_MS);
    return this.prisma.$queryRaw<PreviewJob[]>`
      UPDATE meeting_files SET
        preview_lease_until = ${leaseUntil},
        preview_attempts = preview_attempts + 1,
        updated_at = ${now}
      WHERE id IN (
        SELECT id FROM meeting_files
        WHERE upload_status = 'uploaded' AND preview_state = 'pending'
          AND preview_attempts < ${PREVIEW_MAX_ATTEMPTS}
          AND (preview_lease_until IS NULL OR preview_lease_until < ${now})
        ORDER BY uploaded_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, meeting_id AS "meetingId", storage_key AS "storageKey",
        mime_type AS "mimeType", kind::text AS kind, preview_attempts AS attempts`;
  }

  /**
   * Files whose last attempt died with its process (the lease expired without a result) and that
   * have no attempts left: they would never be claimed again, so they end as `failed`.
   */
  private async failExhausted(): Promise<void> {
    const now = new Date(); // see claim()
    const count = await this.prisma.$executeRaw`
      UPDATE meeting_files SET
        preview_state = 'failed', preview_lease_until = NULL, updated_at = ${now}
      WHERE upload_status = 'uploaded' AND preview_state = 'pending'
        AND preview_attempts >= ${PREVIEW_MAX_ATTEMPTS}
        AND (preview_lease_until IS NULL OR preview_lease_until < ${now})`;
    if (count > 0) this.logger.warn(`Marked ${count} preview(s) failed after their last attempt`);
  }

  private start(job: PreviewJob): void {
    this.running++;
    const run = this.process(job)
      .catch((error: unknown) => {
        this.logger.error(`Preview job for file ${job.id} crashed: ${String(error)}`);
      })
      .finally(() => {
        this.running--;
        this.jobs.delete(run);
        this.kick();
      });
    this.jobs.add(run);
  }

  private async process(job: PreviewJob): Promise<void> {
    const controller = new AbortController();
    this.controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);
    try {
      const result = await this.generator.generate(job, controller.signal);
      if (this.stopped) {
        this.interrupted.add(job.id);
        return;
      }

      if (result.state === 'unsupported') {
        await this.finish(job, 'unsupported');
        return;
      }
      const keys = {
        preview: previewKeyFor(job.meetingId, job.id),
        thumbnail: thumbnailKeyFor(job.meetingId, job.id),
      };
      await this.storage.put(keys.preview, result.body, PREVIEW_MIME_TYPE);
      await this.storage.put(keys.thumbnail, result.thumbnail, PREVIEW_MIME_TYPE);
      if (!(await this.finish(job, 'ready', keys))) {
        // The file was deleted meanwhile; its row is gone, so is the reason to keep the preview.
        await this.storage.delete([keys.preview, keys.thumbnail]);
      }
    } catch (error) {
      // Shutting down: the row is handed back and the job runs again after the restart.
      if (this.stopped) {
        this.interrupted.add(job.id);
        return;
      }
      await this.handleFailure(job, error);
    } finally {
      clearTimeout(timeout);
      this.controllers.delete(controller);
    }
  }

  private async handleFailure(job: PreviewJob, error: unknown): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof UnrenderableFileError) {
      // The content itself is the problem (e.g. a corrupted PDF): retrying cannot help. The file
      // stays downloadable; only its preview is missing.
      this.logger.warn(`Preview of file ${job.id} failed: ${reason}`);
      await this.finish(job, 'failed');
      return;
    }
    if (job.attempts >= PREVIEW_MAX_ATTEMPTS) {
      this.logger.warn(
        `Preview of file ${job.id} failed after ${job.attempts} attempts: ${reason}`,
      );
      await this.finish(job, 'failed');
      return;
    }
    this.logger.warn(`Preview of file ${job.id} failed (attempt ${job.attempts}): ${reason}`);
    // Keep the row pending and let the lease run out a little later than now, for a retry.
    await this.prisma.meetingFile.updateMany({
      where: { id: job.id, previewState: 'pending' },
      data: { previewLeaseUntil: new Date(Date.now() + PREVIEW_RETRY_DELAY_MS) },
    });
  }

  /**
   * Records the final state. Conditional on the row still waiting for its preview, so a file that
   * was deleted meanwhile is not recreated. Returns whether the row was updated.
   */
  private async finish(
    job: PreviewJob,
    state: PreviewState,
    keys?: { preview: string; thumbnail: string },
  ): Promise<boolean> {
    const { count } = await this.prisma.meetingFile.updateMany({
      where: { id: job.id, previewState: 'pending' },
      data: {
        previewState: state,
        previewKey: keys?.preview ?? null,
        previewThumbnailKey: keys?.thumbnail ?? null,
        previewLeaseUntil: null,
      },
    });
    return count > 0;
  }
}
