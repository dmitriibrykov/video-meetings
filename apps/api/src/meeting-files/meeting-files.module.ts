import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MeetingsModule } from '../meetings/meetings.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { AbandonedUploadsSweeper } from './abandoned-uploads.sweeper.js';
import { MeetingFilesController } from './meeting-files.controller.js';
import { MeetingFilesService } from './meeting-files.service.js';
import { PreviewGenerator } from './previews/preview-generator.js';
import { PreviewWorker } from './previews/preview-worker.js';

@Module({
  imports: [AuthModule, MeetingsModule, StorageModule],
  controllers: [MeetingFilesController],
  providers: [MeetingFilesService, AbandonedUploadsSweeper, PreviewWorker, PreviewGenerator],
  // For a future meeting deletion: deleteAllForMeeting() before the DB cascade.
  exports: [MeetingFilesService],
})
export class MeetingFilesModule {}
