import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/auth-user.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { createFileSchema, type CreateFileDto } from './meeting-files.schemas.js';
import {
  MeetingFilesService,
  type MeetingFileDto,
  type StartedUpload,
} from './meeting-files.service.js';

@Controller('meetings/:meetingId/files')
@UseGuards(JwtAuthGuard)
export class MeetingFilesController {
  constructor(private readonly files: MeetingFilesService) {}

  @Post()
  startUpload(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Body({ schema: createFileSchema }) dto: CreateFileDto,
  ): Promise<StartedUpload> {
    return this.files.startUpload(user, meetingId, dto);
  }

  @Post(':fileId/complete')
  @HttpCode(200)
  completeUpload(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Param('fileId') fileId: string,
  ): Promise<MeetingFileDto> {
    return this.files.completeUpload(user, meetingId, fileId);
  }

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
  ): Promise<MeetingFileDto[]> {
    return this.files.list(user, meetingId);
  }

  @Get(':fileId/download')
  download(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Param('fileId') fileId: string,
  ): Promise<{ url: string }> {
    return this.files.downloadUrl(user, meetingId, fileId);
  }

  @Get(':fileId/playback')
  playback(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Param('fileId') fileId: string,
  ): Promise<{ url: string }> {
    return this.files.playbackUrl(user, meetingId, fileId);
  }

  @Get(':fileId/preview')
  preview(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Param('fileId') fileId: string,
  ): Promise<{ url: string }> {
    return this.files.previewUrl(user, meetingId, fileId);
  }

  @Delete(':fileId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() user: AuthUser,
    @Param('meetingId') meetingId: string,
    @Param('fileId') fileId: string,
  ): Promise<void> {
    return this.files.remove(user, meetingId, fileId);
  }
}
