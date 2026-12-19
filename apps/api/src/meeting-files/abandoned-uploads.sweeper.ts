import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { MeetingFilesService } from './meeting-files.service.js';

/** How often abandoned uploads are looked for. */
export const SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/** Periodically removes uploads that were started but never completed (rows and objects). */
@Injectable()
export class AbandonedUploadsSweeper {
  private readonly logger = new Logger(AbandonedUploadsSweeper.name);

  constructor(private readonly files: MeetingFilesService) {}

  @Interval(SWEEP_INTERVAL_MS)
  async sweep(): Promise<void> {
    try {
      const removed = await this.files.removeAbandonedUploads();
      if (removed > 0) this.logger.log(`Removed ${removed} abandoned upload(s)`);
    } catch (error) {
      // The next tick tries again; a failing sweep must not crash the api.
      this.logger.error(`Sweeping abandoned uploads failed: ${String(error)}`);
    }
  }
}
