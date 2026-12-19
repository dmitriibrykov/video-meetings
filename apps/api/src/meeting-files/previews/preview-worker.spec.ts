import type { PrismaService } from '../../prisma/prisma.service.js';
import type { StorageService } from '../../storage/storage.service.js';
import {
  UnrenderableFileError,
  type PreviewGenerator,
  type PreviewJob,
} from './preview-generator.js';
import { previewKeyFor, thumbnailKeyFor } from './preview-key.js';
import {
  PREVIEW_CONCURRENCY,
  PREVIEW_MAX_ATTEMPTS,
  PREVIEW_POLL_MS,
  PREVIEW_TIMEOUT_MS,
  PreviewWorker,
} from './preview-worker.js';

const job = (n: number, attempts = 1): PreviewJob => ({
  id: `file-${n}`,
  meetingId: 'meeting',
  storageKey: `meetings/meeting/files/file-${n}/copy`,
  mimeType: 'image/png',
  kind: 'document',
  attempts,
});

/** Lets pending promise callbacks (the worker's fire-and-forget chains) run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('PreviewWorker', () => {
  const prisma = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    meetingFile: { updateMany: vi.fn() },
  };
  const storage = { put: vi.fn(), delete: vi.fn() };
  const generator = { generate: vi.fn() };
  let worker: PreviewWorker;

  /** Each claim returns the next batch; afterwards there is nothing left to claim. */
  function queue(...batches: PreviewJob[][]) {
    for (const batch of batches) prisma.$queryRaw.mockResolvedValueOnce(batch);
    prisma.$queryRaw.mockResolvedValue([]);
  }

  beforeEach(() => {
    vi.resetAllMocks();
    prisma.$executeRaw.mockResolvedValue(0);
    prisma.meetingFile.updateMany.mockResolvedValue({ count: 1 });
    storage.put.mockResolvedValue(undefined);
    storage.delete.mockResolvedValue(undefined);
    worker = new PreviewWorker(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      generator as unknown as PreviewGenerator,
    );
  });

  afterEach(() => vi.useRealTimers());

  it('polls every 10 seconds', () => {
    const handler = Reflect.get(PreviewWorker.prototype, 'poll') as object;
    expect(Reflect.getMetadata('SCHEDULE_INTERVAL_OPTIONS', handler)).toMatchObject({
      timeout: PREVIEW_POLL_MS,
    });
  });

  it('stores a ready preview and its thumbnail under their keys and records both', async () => {
    const body = new Uint8Array([1, 2, 3]);
    const thumbnail = new Uint8Array([4]);
    generator.generate.mockResolvedValue({ state: 'ready', body, thumbnail });
    queue([job(1)]);

    worker.kick();
    await settle();

    const keys = {
      preview: previewKeyFor('meeting', 'file-1'),
      thumbnail: thumbnailKeyFor('meeting', 'file-1'),
    };
    expect(storage.put).toHaveBeenCalledWith(keys.preview, body, 'image/webp');
    expect(storage.put).toHaveBeenCalledWith(keys.thumbnail, thumbnail, 'image/webp');
    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', previewState: 'pending' },
      data: {
        previewState: 'ready',
        previewKey: keys.preview,
        previewThumbnailKey: keys.thumbnail,
        previewLeaseUntil: null,
      },
    });
  });

  it('records unsupported without storing anything', async () => {
    queue([job(1)]);
    generator.generate.mockResolvedValue({ state: 'unsupported' });

    worker.kick();
    await settle();

    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', previewState: 'pending' },
      data: {
        previewState: 'unsupported',
        previewKey: null,
        previewThumbnailKey: null,
        previewLeaseUntil: null,
      },
    });
  });

  it('removes the preview when the file was deleted while it was rendered', async () => {
    queue([job(1)]);
    generator.generate.mockResolvedValue({
      state: 'ready',
      body: new Uint8Array([1]),
      thumbnail: new Uint8Array([2]),
    });
    prisma.meetingFile.updateMany.mockResolvedValue({ count: 0 });

    worker.kick();
    await settle();

    expect(storage.delete).toHaveBeenCalledWith([
      previewKeyFor('meeting', 'file-1'),
      thumbnailKeyFor('meeting', 'file-1'),
    ]);
  });

  it('retries a failed attempt later by keeping the row pending with a short lease', async () => {
    queue([job(1, 1)]);
    generator.generate.mockRejectedValue(new Error('storage timeout'));

    worker.kick();
    await settle();

    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', previewState: 'pending' },
      data: { previewLeaseUntil: expect.any(Date) as unknown },
    });
    const [[{ data }]] = prisma.meetingFile.updateMany.mock.calls as [
      [{ data: { previewLeaseUntil: Date } }],
    ];
    expect(data.previewLeaseUntil.getTime()).toBeGreaterThan(Date.now());
  });

  it('marks an unrenderable file failed at once, without retrying', async () => {
    queue([job(1, 1)]);
    generator.generate.mockRejectedValue(new UnrenderableFileError('corrupted PDF'));

    worker.kick();
    await settle();

    expect(prisma.meetingFile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', previewState: 'pending' },
      data: {
        previewState: 'failed',
        previewKey: null,
        previewThumbnailKey: null,
        previewLeaseUntil: null,
      },
    });
  });

  it('marks the preview failed after the last attempt', async () => {
    queue([job(1, PREVIEW_MAX_ATTEMPTS)]);
    generator.generate.mockRejectedValue(new Error('broken file'));

    worker.kick();
    await settle();

    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: 'file-1', previewState: 'pending' },
      data: {
        previewState: 'failed',
        previewKey: null,
        previewThumbnailKey: null,
        previewLeaseUntil: null,
      },
    });
  });

  it('runs at most PREVIEW_CONCURRENCY jobs and claims more as they finish', async () => {
    const releases: (() => void)[] = [];
    generator.generate.mockImplementation(
      () =>
        new Promise((resolve) => releases.push(() => resolve({ state: 'unsupported' as const }))),
    );
    queue([job(1), job(2)], [job(3)]);

    worker.kick();
    await settle();
    expect(worker.activeJobs).toBe(PREVIEW_CONCURRENCY);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);

    releases[0]?.();
    await settle();
    expect(generator.generate).toHaveBeenCalledTimes(3);

    releases[1]?.();
    releases[2]?.();
    await settle();
    expect(worker.activeJobs).toBe(0);
  });

  it('aborts a job that runs past the timeout and counts it as a failed attempt', async () => {
    vi.useFakeTimers();
    queue([job(1, 1)]);
    generator.generate.mockImplementation(
      (_job: PreviewJob, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

    worker.kick();
    await vi.advanceTimersByTimeAsync(PREVIEW_TIMEOUT_MS);

    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { previewLeaseUntil: expect.any(Date) as unknown } }),
    );
  });

  it('recovers after a restart: the poll fails exhausted jobs and claims expired leases', async () => {
    queue([job(1, 2)]);
    generator.generate.mockResolvedValue({ state: 'unsupported' });

    await worker.poll();
    await settle();

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(generator.generate).toHaveBeenCalledWith(job(1, 2), expect.any(AbortSignal));
  });

  it('never throws from the poll, so the timer keeps running', async () => {
    prisma.$executeRaw.mockRejectedValue(new Error('db down'));

    await expect(worker.poll()).resolves.toBeUndefined();
  });

  it('on module destroy aborts running jobs, hands their rows back and stops claiming', async () => {
    let aborted = false;
    queue([job(1)]);
    generator.generate.mockImplementation(
      (_job: PreviewJob, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );

    worker.kick();
    await settle();
    await worker.onModuleDestroy();

    expect(aborted).toBe(true);
    // Before Prisma disconnects: lease cleared, the interrupted attempt not counted.
    expect(prisma.meetingFile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['file-1'] }, previewState: 'pending' },
      data: { previewLeaseUntil: null, previewAttempts: { decrement: 1 } },
    });

    prisma.$queryRaw.mockClear();
    worker.kick();
    await worker.poll();
    await settle();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('on module destroy with no jobs running touches nothing', async () => {
    await worker.onModuleDestroy();

    expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
  });

  it('compares leases with a time from the api, never the session-local now()', async () => {
    queue();

    await worker.poll();

    for (const mock of [prisma.$queryRaw, prisma.$executeRaw]) {
      const [strings, ...values] = mock.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
      expect(strings.join('?')).not.toMatch(/now\(\)/i);
      expect(values.some((value) => value instanceof Date)).toBe(true);
    }
  });
});
