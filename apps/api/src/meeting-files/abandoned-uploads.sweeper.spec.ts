import { AbandonedUploadsSweeper, SWEEP_INTERVAL_MS } from './abandoned-uploads.sweeper.js';
import type { MeetingFilesService } from './meeting-files.service.js';

describe('AbandonedUploadsSweeper', () => {
  const files = { removeAbandonedUploads: vi.fn() };
  const sweeper = new AbandonedUploadsSweeper(files as unknown as MeetingFilesService);

  beforeEach(() => vi.resetAllMocks());

  // The metadata key @nestjs/schedule reads; checks the decorator is on the method.
  it('runs every 10 minutes', () => {
    const handler = Reflect.get(AbandonedUploadsSweeper.prototype, 'sweep') as object;
    expect(Reflect.getMetadata('SCHEDULE_INTERVAL_OPTIONS', handler)).toMatchObject({
      timeout: SWEEP_INTERVAL_MS,
    });
    expect(SWEEP_INTERVAL_MS).toBe(600_000);
  });

  it('removes abandoned uploads', async () => {
    files.removeAbandonedUploads.mockResolvedValue(3);

    await sweeper.sweep();

    expect(files.removeAbandonedUploads).toHaveBeenCalledTimes(1);
  });

  it('never throws, so the timer keeps running', async () => {
    files.removeAbandonedUploads.mockRejectedValue(new Error('db down'));

    await expect(sweeper.sweep()).resolves.toBeUndefined();
  });
});
