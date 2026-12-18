import { randomUUID } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import type { MeetingFile, MeetingFileKind, PreviewState } from '../generated/prisma/client.js';
import { MeetingsService } from '../meetings/meetings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService, type PresignedUpload } from '../storage/storage.service.js';
import { fileError } from './file-errors.js';
import { fileTypeFor, SIZE_LIMITS } from './file-kinds.js';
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

/** Final location of a completed file; the only key downloads and previews read. */
export function storageKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/files/${fileId}`;
}

/**
 * Where the client uploads to. A presigned POST can be reused until it expires, so uploads land
 * here and `complete` copies them to the final key: re-posting afterwards cannot replace a file
 * that was already checked and shown to others.
 */
export function uploadKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/uploads/${fileId}`;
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
  private readonly logger = new Logger(MeetingFilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meetings: MeetingsService,
    private readonly storage: StorageService,
  ) {}

  /**
   * Creates a pending record and a presigned POST the client uploads the bytes with. The type
   * comes from the extension (the reported MIME type only has to agree with it) and decides the
   * kind and its size limit; the file is stored with that type's canonical MIME type.
   */
  async startUpload(user: AuthUser, meetingId: string, dto: CreateFileDto): Promise<StartedUpload> {
    await this.meetings.findOneForUser(user, meetingId);

    const type = fileTypeFor(dto.name, dto.mimeType);
    if (!type) throw fileError('unsupportedType');
    const { kind, mimeType } = type;
    if (dto.size > SIZE_LIMITS[kind]) throw fileError('fileTooLarge');

    const id = randomUUID();
    const storageKey = storageKeyFor(meetingId, id);

    const file = await this.prisma.meetingFile.create({
      data: {
        id,
        meetingId,
        uploaderId: user.id,
        originalName: dto.name,
        mimeType,
        size: BigInt(dto.size),
        storageKey,
        kind,
      },
      include: withUploader,
    });

    const upload = await this.storage.presignUpload({
      key: uploadKeyFor(meetingId, id),
      contentType: mimeType,
      size: dto.size,
      expiresIn: UPLOAD_TTL[kind],
    });

    return { file: toFileDto(file), upload };
  }

  /**
   * Confirms that the upload arrived, copies it to the final key and marks the file uploaded.
   * Idempotent: completing an uploaded file returns it unchanged, and a retry after a failure
   * part-way repeats the copy. Only the uploader sees their pending file.
   * Content checks (a later phase) must read the final key, not the upload key.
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

    const uploadKey = uploadKeyFor(meetingId, file.id);
    const object = await this.storage.head(uploadKey);
    if (!object || BigInt(object.size) !== file.size) {
      throw fileError('uploadIncomplete');
    }

    // The policy pins the size, so the copy has it too. Whatever the copy holds is what gets
    // served from now on; later content checks must read it, not the upload key.
    try {
      await this.storage.copy(uploadKey, file.storageKey);
    } catch (error) {
      // A concurrent complete may have finished and removed the upload object meanwhile.
      const current = await this.prisma.meetingFile.findUniqueOrThrow({
        where: { id: file.id },
        include: withUploader,
      });
      if (current.uploadStatus === 'uploaded') return toFileDto(current);
      throw error;
    }

    // Conditional update: a concurrent complete must not flip the row twice.
    await this.prisma.meetingFile.updateMany({
      where: { id: file.id, uploadStatus: 'pending' },
      data: { uploadStatus: 'uploaded', uploadedAt: new Date() },
    });

    // Best effort: a leftover upload object is never served, and meeting deletion removes the
    // whole `meetings/{id}/` prefix.
    await this.storage.delete([uploadKey]).catch((error: unknown) => {
      this.logger.warn(`Could not delete upload object ${uploadKey}: ${String(error)}`);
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
