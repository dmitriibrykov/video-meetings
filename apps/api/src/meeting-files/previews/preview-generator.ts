import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp, { type Sharp } from 'sharp';
import type { Env } from '../../config/env.js';
import type { MeetingFileKind } from '../../generated/prisma/client.js';
import { StorageService } from '../../storage/storage.service.js';
import { runTool } from './run-tool.js';

/** One claimed preview job: the file to render, as the worker read it from its row. */
export interface PreviewJob {
  id: string;
  meetingId: string;
  /** The checked copy; previews never read the upload key. */
  storageKey: string;
  mimeType: string;
  kind: MeetingFileKind;
  /** Attempts so far, this one included. */
  attempts: number;
}

/**
 * What rendering a preview gave: a WebP image and its small square thumbnail, or nothing because
 * the type has no preview.
 */
export type PreviewResult =
  { state: 'ready'; body: Uint8Array; thumbnail: Uint8Array } | { state: 'unsupported' };

/** Longest side of a preview, in pixels: enough for the viewer, small enough for the list. */
export const PREVIEW_MAX_SIDE = 960;
/**
 * Side of the square thumbnail the files list shows (56 CSS px), with room for 2x-3x screens. The
 * list would otherwise load a 960 px preview per row.
 */
export const THUMBNAIL_SIDE = 160;
/** Larger images are refused instead of decoded: stops decompression bombs. */
const MAX_INPUT_PIXELS = 50_000_000;
/** A PNG frame from ffmpeg or pdftoppm is never this big at PREVIEW_MAX_SIDE. */
const MAX_FRAME_BYTES = 20 * 1024 ** 2;
/** Lifetime of the URL ffmpeg reads the video through; a job never runs longer. */
const VIDEO_URL_TTL = 5 * 60;
/** Where in a video the poster frame is taken, in seconds (the first frame is often black). */
const POSTER_AT = 1;

/** Null: the file has nothing to show (e.g. a WebM with only an audio track). */
type Renderer = (job: PreviewJob, signal: AbortSignal) => Promise<Uint8Array | null>;

/**
 * The file's content cannot be rendered (a corrupted PDF or image, an unreadable video, a missing
 * tool): another attempt would fail the same way, so the preview is `failed` at once. Any other
 * error (storage, network, the job's timeout) is worth a retry.
 */
export class UnrenderableFileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'UnrenderableFileError';
  }
}

/** ffmpeg's message when the input has no video stream (`-map 0:v:0?` selected nothing). */
const NO_VIDEO_STREAM = 'does not contain any stream';
/**
 * ffmpeg's messages when the storage, not the file, is the problem (it is down, restarting, slow,
 * or answers with an HTTP error): retryable.
 */
const STORAGE_UNREACHABLE =
  /Connection refused|Connection reset|Connection timed out|timed out|Network is unreachable|Server returned|Input\/output error|I\/O error/i;
/** ffmpeg demuxers by stored MIME type, so the container is never guessed from the content. */
const VIDEO_DEMUXERS: Readonly<Record<string, string>> = {
  'video/mp4': 'mov', // the ISO BMFF demuxer (mov, mp4, m4a, 3gp)
  'video/webm': 'matroska', // Matroska and WebM
};

/**
 * Renders the preview image of a file: a thumbnail for images, the first page for PDFs and a
 * poster frame for videos, always as WebP. Audio, Office documents and text have no preview
 * (`unsupported`), without spawning anything. Must stop when `signal` aborts (the job's timeout).
 */
@Injectable()
export class PreviewGenerator implements OnApplicationBootstrap {
  private readonly logger = new Logger(PreviewGenerator.name);
  private readonly ffmpeg: string;
  private readonly pdftoppm: string;
  /** Renderers by the stored (canonical) MIME type; every other type is `unsupported`. */
  private readonly renderers: Readonly<Record<string, Renderer>> = {
    'image/png': (job, signal) => this.renderImage(job, signal),
    'image/jpeg': (job, signal) => this.renderImage(job, signal),
    'image/webp': (job, signal) => this.renderImage(job, signal),
    'application/pdf': (job, signal) => this.renderPdf(job, signal),
    'video/mp4': (job, signal) => this.renderVideo(job, signal),
    'video/webm': (job, signal) => this.renderVideo(job, signal),
  };

  constructor(
    private readonly storage: StorageService,
    config: ConfigService<Env, true>,
  ) {
    this.ffmpeg = config.get('FFMPEG_PATH', { infer: true });
    this.pdftoppm = config.get('PDFTOPPM_PATH', { infer: true });
  }

  /**
   * Checks once that the native tools run, so a missing one shows up in the log at startup
   * instead of as unexplained `failed` previews. The api starts either way.
   */
  onApplicationBootstrap(): void {
    this.checkTools().catch((error: unknown) => {
      this.logger.error(`Checking preview tools failed: ${String(error)}`);
    });
  }

  async generate(job: PreviewJob, signal: AbortSignal): Promise<PreviewResult> {
    const render = this.renderers[job.mimeType];
    if (!render) return { state: 'unsupported' };
    const body = await render(job, signal);
    if (!body) return { state: 'unsupported' };
    // A PDF page is cropped from the top, where its title is; its middle is often blank.
    const thumbnail = await rendering(signal, 'thumbnail', () =>
      toThumbnail(body, job.mimeType === 'application/pdf' ? 'top' : 'centre'),
    );
    return { state: 'ready', body, thumbnail };
  }

  async checkTools(): Promise<void> {
    const tools = [
      { name: 'ffmpeg', command: this.ffmpeg, args: ['-version'], for: 'video posters' },
      { name: 'pdftoppm', command: this.pdftoppm, args: ['-v'], for: 'PDF previews' },
    ];
    for (const tool of tools) {
      try {
        await runTool(tool.command, tool.args, {
          signal: AbortSignal.timeout(10_000),
          maxStdout: 1024 ** 2,
        });
      } catch (error) {
        this.logger.error(
          `${tool.name} (${tool.command}) is not usable, ${tool.for} will fail: ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** Images are decoded from a local copy, so a decoding error is told apart from a download one. */
  private renderImage(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array> {
    return this.withLocalCopy(job, signal, (input) =>
      rendering(signal, 'image', () =>
        toWebp(sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })).toBuffer(),
      ),
    );
  }

  /** pdftoppm needs a seekable file: the cross-reference table is at the end. */
  private renderPdf(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array> {
    return this.withLocalCopy(job, signal, async (input) => {
      // No output root: with -singlefile, the PNG goes to stdout.
      const png = await rendering(signal, 'PDF', () =>
        runTool(
          this.pdftoppm,
          [
            '-f',
            '1',
            '-l',
            '1',
            '-singlefile',
            '-png',
            '-scale-to',
            String(PREVIEW_MAX_SIDE),
            input,
          ],
          { signal, maxStdout: MAX_FRAME_BYTES },
        ),
      );
      if (png.length === 0) throw new UnrenderableFileError('pdftoppm rendered no page');
      return fromFrame(png, signal);
    });
  }

  /**
   * ffmpeg reads the video through a presigned URL and seeks with Range requests: it fetches the
   * headers, the index and a few KB around the frame, never the whole recording.
   */
  private async renderVideo(job: PreviewJob, signal: AbortSignal): Promise<Uint8Array | null> {
    const url = await this.storage.presignInternalGet(job.storageKey, VIDEO_URL_TTL);
    const demuxer = VIDEO_DEMUXERS[job.mimeType] ?? 'mov';
    let frame = await this.videoFrame(url, demuxer, POSTER_AT, signal);
    // A clip shorter than POSTER_AT gives no frame there: take the first one.
    if (frame?.length === 0) frame = await this.videoFrame(url, demuxer, 0, signal);
    if (frame === null) return null;
    if (frame.length === 0) throw new UnrenderableFileError('The video has no frame to show');
    return fromFrame(frame, signal);
  }

  /** A PNG of the frame at `at` seconds, empty past the end, or null without a video track. */
  private async videoFrame(
    url: string,
    demuxer: string,
    at: number,
    signal: AbortSignal,
  ): Promise<Buffer | null> {
    try {
      return await rendering(signal, 'video', () =>
        runTool(
          this.ffmpeg,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            // Only the storage URL over HTTP(S), read with the demuxer of the type checked at
            // upload: ffmpeg's probing never picks a playlist or reference format that opens
            // other URLs or local files.
            '-protocol_whitelist',
            'http,https,tcp,tls',
            '-f',
            demuxer,
            // Before -i: a fast seek in the input.
            '-ss',
            String(at),
            '-i',
            url,
            // The first video stream, if any (`?`): a WebM may hold only audio.
            '-map',
            '0:v:0?',
            '-frames:v',
            '1',
            '-vf',
            `scale='min(${PREVIEW_MAX_SIDE},iw)':-2`,
            '-f',
            'image2pipe',
            '-c:v',
            'png',
            'pipe:1',
          ],
          { signal, maxStdout: MAX_FRAME_BYTES },
        ),
      );
    } catch (error) {
      if (!(error instanceof UnrenderableFileError)) throw error;
      if (error.message.includes(NO_VIDEO_STREAM)) return null;
      // ffmpeg reads the storage itself, so a storage outage is an error exit too: retry it.
      if (STORAGE_UNREACHABLE.test(error.message)) {
        throw new Error(`Storage unreachable while reading the video: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * Downloads the file (at most 100 MB: images and PDFs are documents) to a temporary directory,
   * runs `render` on it and removes the directory whatever happens. Download errors stay
   * retryable; `render` decides what is unrenderable.
   */
  private async withLocalCopy<T>(
    job: PreviewJob,
    signal: AbortSignal,
    render: (path: string) => Promise<T>,
  ): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'preview-'));
    try {
      const input = join(dir, 'input');
      const source = await this.storage.getStream(job.storageKey, signal);
      await pipeline(source, createWriteStream(input), { signal });
      return await render(input);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/**
 * Runs a step that reads the file's content. Its errors mean the content cannot be rendered,
 * unless the job was aborted (the timeout), which is retried.
 */
async function rendering<T>(signal: AbortSignal, what: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (signal.aborted || error instanceof UnrenderableFileError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new UnrenderableFileError(`Cannot render the ${what}: ${reason}`, { cause: error });
  }
}

/** The common output: EXIF orientation applied, at most PREVIEW_MAX_SIDE, WebP. */
function toWebp(image: Sharp): Sharp {
  return image
    .rotate()
    .resize(PREVIEW_MAX_SIDE, PREVIEW_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80 });
}

/** The square thumbnail, cropped from the (already small, already oriented) preview. */
function toThumbnail(preview: Uint8Array, position: 'top' | 'centre'): Promise<Buffer> {
  return sharp(preview)
    .resize(THUMBNAIL_SIDE, THUMBNAIL_SIDE, { fit: 'cover', position })
    .webp({ quality: 75 })
    .toBuffer();
}

/** Converts a PNG frame from ffmpeg or pdftoppm. */
function fromFrame(png: Buffer, signal: AbortSignal): Promise<Uint8Array> {
  return rendering(signal, 'frame', () =>
    toWebp(sharp(png, { limitInputPixels: MAX_INPUT_PIXELS })).toBuffer(),
  );
}
