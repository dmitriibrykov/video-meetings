import { randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import type { MeetingFile, MeetingFileKind, PreviewState } from '../generated/prisma/client.js';
import { MeetingsService } from '../meetings/meetings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService, type PresignedUpload } from '../storage/storage.service.js';
import type { CreateFileDto } from './meeting-files.schemas.js';

/** A file as the api returns it. `size` is a number: JSON cannot carry a BigInt. */
export interface MeetingFileDto {
  id: string;
  meetingId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: MeetingFileKind;
  previewState: PreviewState;
  uploader: { id: string; email: string };
  uploadedAt: Date | null;
  createdAt: Date;
}

export interface StartedUpload {
  file: MeetingFileDto;
  upload: PresignedUpload;
}

/** Seconds a presigned upload is valid. A 2 GB recording on a slow link needs longer. */
const UPLOAD_TTL: Record<MeetingFileKind, number> = { document: 15 * 60, recording: 60 * 60 };
/** Seconds a download URL is valid; every download asks for a fresh one. */
const DOWNLOAD_TTL = 5 * 60;

const uuid = z.uuid();

type FileWithUploader = MeetingFile & { uploader: { id: string; email: string } };

const withUploader = { uploader: { select: { id: true, email: true } } } as const;

export function storageKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/files/${fileId}`;
}

/** Phase 1 has no type allowlist yet: audio and video are recordings, the rest are documents. */
export function kindFor(mimeType: string): MeetingFileKind {
  return mimeType.startsWith('audio/') || mimeType.startsWith('video/') ? 'recording' : 'document';
}

export function toFileDto(file: FileWithUploader): MeetingFileDto {
  return {
    id: file.id,
    meetingId: file.meetingId,
    name: file.originalName,
    mimeType: file.mimeType,
    size: Number(file.size),
    kind: file.kind,
    previewState: file.previewState,
    uploader: file.uploader,
    uploadedAt: file.uploadedAt,
    createdAt: file.createdAt,
  };
}

const fileNotFound = () => new NotFoundException('File not found');

@Injectable()
export class MeetingFilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly meetings: MeetingsService,
    private readonly storage: StorageService,
  ) {}

  /** Creates a pending record and a presigned POST the client uploads the bytes with. */
  async startUpload(user: AuthUser, meetingId: string, dto: CreateFileDto): Promise<StartedUpload> {
    await this.meetings.findOneForUser(user, meetingId);

    const id = randomUUID();
    const kind = kindFor(dto.mimeType);
    const storageKey = storageKeyFor(meetingId, id);

    const file = await this.prisma.meetingFile.create({
      data: {
        id,
        meetingId,
        uploaderId: user.id,
        originalName: dto.name,
        mimeType: dto.mimeType,
        size: BigInt(dto.size),
        storageKey,
        kind,
      },
      include: withUploader,
    });

    const upload = await this.storage.presignUpload({
      key: storageKey,
      contentType: dto.mimeType,
      size: dto.size,
      expiresIn: UPLOAD_TTL[kind],
    });

    return { file: toFileDto(file), upload };
  }

  /**
   * Confirms that the object arrived and marks the file uploaded. Idempotent: completing an
   * uploaded file returns it unchanged. Only the uploader sees their pending file.
   */
  async completeUpload(user: AuthUser, meetingId: string, fileId: string): Promise<MeetingFileDto> {
    await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploaderId: user.id },
      include: withUploader,
    });
    if (!file) throw fileNotFound();
    if (file.uploadStatus === 'uploaded') return toFileDto(file);

    const object = await this.storage.head(file.storageKey);
    if (!object || BigInt(object.size) !== file.size) {
      throw new ConflictException({
        code: 'uploadIncomplete',
        message: 'The file has not been uploaded to storage',
      });
    }

    // Conditional update: a concurrent complete must not flip the row twice.
    await this.prisma.meetingFile.updateMany({
      where: { id: file.id, uploadStatus: 'pending' },
      data: { uploadStatus: 'uploaded', uploadedAt: new Date() },
    });

    const uploaded = await this.prisma.meetingFile.findUniqueOrThrow({
      where: { id: file.id },
      include: withUploader,
    });
    return toFileDto(uploaded);
  }

  /** Uploaded files of a meeting, newest first. */
  async list(user: AuthUser, meetingId: string): Promise<MeetingFileDto[]> {
    await this.meetings.findOneForUser(user, meetingId);

    const files = await this.prisma.meetingFile.findMany({
      where: { meetingId, uploadStatus: 'uploaded' },
      include: withUploader,
      orderBy: { uploadedAt: 'desc' },
    });
    return files.map(toFileDto);
  }

  /** A short-lived URL that downloads the file under its original name. */
  async downloadUrl(user: AuthUser, meetingId: string, fileId: string): Promise<{ url: string }> {
    await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
    });
    if (!file) throw fileNotFound();

    const url = await this.storage.presignDownload(file.storageKey, {
      fileName: file.originalName,
      contentType: file.mimeType,
      expiresIn: DOWNLOAD_TTL,
    });
    return { url };
  }
}
