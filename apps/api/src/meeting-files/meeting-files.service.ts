import { randomUUID } from 'node:crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import type {
  Meeting,
  MeetingFile,
  MeetingFileKind,
  PreviewState,
} from '../generated/prisma/client.js';
import { MeetingsService } from '../meetings/meetings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService, type PresignedUpload } from '../storage/storage.service.js';
import { fileError, type FileErrorCode } from './file-errors.js';
import {
  checkContent,
  contentMimeType,
  fileTypeFor,
  SIZE_LIMITS,
  TEXT_SAMPLE_BYTES,
} from './file-kinds.js';
import type { CreateFileDto } from './meeting-files.schemas.js';
import { previewKeyFor, thumbnailKeyFor } from './previews/preview-key.js';
import { PreviewWorker } from './previews/preview-worker.js';

/** A file as the api returns it. `size` is a number: JSON cannot carry a BigInt. */
export interface MeetingFileDto {
  id: string;
  meetingId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: MeetingFileKind;
  previewState: PreviewState;
  /**
   * A presigned URL of the WebP preview when `previewState` is `ready` (in the list only, valid for
   * an hour), otherwise null.
   */
  previewUrl: string | null;
  /**
   * A presigned URL of a small square crop of the preview, for the files list, when `previewState`
   * is `ready` (the preview itself for previews made before thumbnails existed), otherwise null.
   */
  thumbnailUrl: string | null;
  uploader: { id: string; email: string };
  uploadedAt: Date | null;
  createdAt: Date;
  /** Whether the current user may delete the file: its uploader or the meeting owner. */
  canDelete: boolean;
}

export interface StartedUpload {
  file: MeetingFileDto;
  upload: PresignedUpload;
}

/** Seconds a presigned upload is valid. A 2 GB recording on a slow link needs longer. */
const UPLOAD_TTL: Record<MeetingFileKind, number> = { document: 15 * 60, recording: 60 * 60 };
/**
 * A pending upload older than this is abandoned. Storage checks a POST policy's expiry when the
 * request arrives, not when it ends, so an upload that started in time may stream for hours: a
 * 2 GB recording at 1 Mbit/s takes about 4.5 hours. Sweeping it mid-flight would lose it and
 * leave an object no row points to, so the cutoff is far above any realistic upload. A pending
 * row is invisible to everyone but its uploader, so waiting only costs storage.
 */
export const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
/** Abandoned uploads removed per sweep; the next sweep takes the rest. */
const SWEEP_BATCH = 500;

/** Seconds a download URL is valid; every download asks for a fresh one. */
const DOWNLOAD_TTL = 5 * 60;
/**
 * Seconds a playback URL is valid. A media element keeps one URL for every Range request while it
 * plays and seeks, so it must outlast a long recording; the player asks for a new one if it ends
 * mid-playback.
 */
const PLAYBACK_TTL = 4 * 60 * 60;
/**
 * Preview and thumbnail URLs are signed for fixed windows of this length, not for the second of
 * the request: every list in the same window gets the same URLs, so the browser serves the images
 * from its cache instead of downloading them again on each refresh of the page.
 */
const PREVIEW_SIGNING_WINDOW_MS = 15 * 60 * 1000;
/**
 * Seconds a preview URL is valid from the start of its window, so at least 45 minutes after it was
 * handed out: the meeting page is rendered fresh, so that is plenty.
 */
const PREVIEW_TTL = 60 * 60;
/**
 * The browser may keep a preview this long. A file's preview never changes (one key per file,
 * rendered once), so a cached copy cannot go stale.
 */
const PREVIEW_CACHE_CONTROL = `private, max-age=${PREVIEW_TTL}, immutable`;

const uuid = z.uuid();

type FileWithUploader = MeetingFile & { uploader: { id: string; email: string } };

const withUploader = { uploader: { select: { id: true, email: true } } } as const;

/** Everything stored for one completed file lives under this prefix (before previews). */
export function fileKeyPrefix(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/files/${fileId}/`;
}

/**
 * A new final location for a file: `meetings/{meetingId}/files/{fileId}/{checkId}`. Every
 * `complete` copies the upload to a key of its own and checks that copy, and the row update that
 * marks the file uploaded records which key won. A concurrent `complete` can therefore never
 * overwrite a checked copy with unchecked bytes. Downloads and previews read the row's key only.
 */
export function newStorageKey(meetingId: string, fileId: string): string {
  return `${fileKeyPrefix(meetingId, fileId)}${randomUUID()}`;
}

/**
 * Where the client uploads to. A presigned POST can be reused until it expires, so uploads land
 * here and `complete` copies them to a final key: re-posting afterwards cannot replace a file
 * that was already checked and shown to others.
 */
export function uploadKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/uploads/${fileId}`;
}

export function toFileDto(
  file: FileWithUploader,
  canDelete: boolean,
  previewUrls: { previewUrl: string | null; thumbnailUrl: string | null } = {
    previewUrl: null,
    thumbnailUrl: null,
  },
): MeetingFileDto {
  return {
    id: file.id,
    meetingId: file.meetingId,
    name: file.originalName,
    mimeType: file.mimeType,
    size: Number(file.size),
    kind: file.kind,
    previewState: file.previewState,
    ...previewUrls,
    uploader: file.uploader,
    uploadedAt: file.uploadedAt,
    createdAt: file.createdAt,
    canDelete,
  };
}

/** The delete rule: the uploader or the meeting owner; other participants may not. */
export function canDeleteFile(user: AuthUser, file: MeetingFile, meeting: Meeting): boolean {
  return file.uploaderId === user.id || meeting.ownerId === user.id;
}

const fileNotFound = () => new NotFoundException('File not found');

@Injectable()
export class MeetingFilesService {
  private readonly logger = new Logger(MeetingFilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly meetings: MeetingsService,
    private readonly storage: StorageService,
    private readonly previews: PreviewWorker,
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
    // Replaced by the checked copy's key on completion; nothing is stored here before that.
    const storageKey = newStorageKey(meetingId, id);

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

    return { file: toFileDto(file, true), upload };
  }

  /**
   * Confirms that the upload arrived, copies it to a final key, checks the copy (size, limit and
   * the type detected from its content) and marks the file uploaded. A rejected file loses its
   * objects and its row, and the error carries a code the web translates.
   * Idempotent: completing an uploaded file returns it unchanged. Only the uploader sees their
   * pending file.
   */
  async completeUpload(user: AuthUser, meetingId: string, fileId: string): Promise<MeetingFileDto> {
    await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploaderId: user.id },
      include: withUploader,
    });
    if (!file) throw fileNotFound();
    if (file.uploadStatus === 'uploaded') return toFileDto(file, true);

    const uploadKey = uploadKeyFor(meetingId, file.id);
    const object = await this.storage.head(uploadKey);
    // Not there yet, or an earlier attempt with other bytes: the client may still upload again.
    if (!object || BigInt(object.size) !== file.size) throw fileError('uploadIncomplete');

    // Everything below reads the copy, never the upload key, which a reused policy can overwrite.
    const storageKey = newStorageKey(meetingId, file.id);
    try {
      await this.storage.copy(uploadKey, storageKey);
    } catch (error) {
      // A concurrent complete may have finished and removed the upload object meanwhile.
      const current = await this.findFile(file.id);
      if (current?.uploadStatus === 'uploaded') return toFileDto(current, true);
      throw error;
    }

    let rejection: FileErrorCode | null;
    try {
      rejection = await this.checkStoredFile(file, storageKey);
    } catch (error) {
      await this.deleteObjects([storageKey]);
      throw error;
    }
    if (rejection === 'uploadIncomplete') {
      // The copy does not match the upload (should not happen: the policy pins the size). Keep
      // the row, as for a missing upload, so the client can retry.
      await this.deleteObjects([storageKey]);
      throw fileError(rejection);
    }
    if (rejection) {
      await this.discard(file, storageKey);
      throw fileError(rejection);
    }

    // Conditional update: only one complete marks the row, and its copy becomes the file.
    const { count } = await this.prisma.meetingFile.updateMany({
      where: { id: file.id, uploadStatus: 'pending' },
      data: { uploadStatus: 'uploaded', uploadedAt: new Date(), storageKey },
    });
    if (count === 0) await this.deleteObjects([storageKey]);
    // The preview is rendered in the background; the response does not wait for it.
    else this.previews.kick();

    // Best effort: a leftover upload object is never served, and the abandoned-upload sweeper or
    // meeting deletion removes it.
    await this.deleteObjects([uploadKey]);

    const current = await this.findFile(file.id);
    if (!current || current.uploadStatus !== 'uploaded') throw fileNotFound();
    return toFileDto(current, true);
  }

  /** Uploaded files of a meeting, newest first, each with whether the user may delete it. */
  async list(user: AuthUser, meetingId: string): Promise<MeetingFileDto[]> {
    const meeting = await this.meetings.findOneForUser(user, meetingId);

    const files = await this.prisma.meetingFile.findMany({
      where: { meetingId, uploadStatus: 'uploaded' },
      include: withUploader,
      orderBy: { uploadedAt: 'desc' },
    });
    return Promise.all(
      files.map(async (file) =>
        toFileDto(file, canDeleteFile(user, file, meeting), await this.presignPreviews(file)),
      ),
    );
  }

  /**
   * A URL a `<video>` or `<audio>` element plays a recording from: `inline` (recordings are
   * served with their canonical audio/video type, never one a browser would render as a page) and
   * valid for `PLAYBACK_TTL`. Storage answers Range requests, so seeking works. 404 for documents,
   * and for a file or meeting the user cannot see.
   */
  async playbackUrl(user: AuthUser, meetingId: string, fileId: string): Promise<{ url: string }> {
    await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploadStatus: 'uploaded', kind: 'recording' },
    });
    if (!file) throw fileNotFound();

    const url = await this.storage.presignDownload(file.storageKey, {
      fileName: file.originalName,
      contentType: file.mimeType,
      inline: true,
      expiresIn: PLAYBACK_TTL,
    });
    return { url };
  }

  /**
   * A short-lived URL of the file's preview image. 404 when the file has no preview (yet, or
   * never: `pending`, `unsupported`, `failed`), and for a file or meeting the user cannot see.
   */
  async previewUrl(user: AuthUser, meetingId: string, fileId: string): Promise<{ url: string }> {
    await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
    });
    const url = file ? (await this.presignPreviews(file)).previewUrl : null;
    if (!url) throw new NotFoundException('Preview not found');
    return { url };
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

  /**
   * Deletes an uploaded file: the row first, so its links return 404 at once, then its objects
   * (best effort: an object left after a storage error is unreachable, and meeting deletion
   * removes the whole prefix). 404 for a meeting or file the user cannot see, 403 `forbidden` for
   * a participant who is neither the uploader nor the meeting owner.
   */
  async remove(user: AuthUser, meetingId: string, fileId: string): Promise<void> {
    const meeting = await this.meetings.findOneForUser(user, meetingId);
    if (!uuid.safeParse(fileId).success) throw fileNotFound();

    const file = await this.prisma.meetingFile.findFirst({
      where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
    });
    if (!file) throw fileNotFound();
    if (!canDeleteFile(user, file, meeting)) throw fileError('forbidden');

    const { count } = await this.prisma.meetingFile.deleteMany({ where: { id: file.id } });
    if (count === 0) throw fileNotFound(); // deleted concurrently

    const keys = new Set([file.storageKey, uploadKeyFor(meetingId, file.id)]);
    // The fixed key too: a preview job may have stored it after the row was read.
    keys.add(previewKeyFor(meetingId, file.id));
    keys.add(thumbnailKeyFor(meetingId, file.id));
    if (file.previewKey) keys.add(file.previewKey);
    if (file.previewThumbnailKey) keys.add(file.previewThumbnailKey);
    try {
      for (const key of await this.storage.listKeys(fileKeyPrefix(meetingId, file.id))) {
        keys.add(key);
      }
    } catch (error) {
      this.logger.warn(`Could not list objects of file ${file.id}: ${String(error)}`);
    }
    await this.deleteObjects([...keys]);
  }

  /**
   * Removes every stored object of a meeting: files, uploads and previews. The DB cascade from
   * `Meeting` removes the rows but never reaches the storage, so a meeting deletion must call
   * this first and delete the meeting only when it succeeded.
   */
  async deleteAllForMeeting(meetingId: string): Promise<void> {
    await this.storage.deletePrefix(`meetings/${meetingId}/`);
  }

  /**
   * Removes uploads that never completed, with whatever they stored. The rows go first, in one
   * statement guarded by `upload_status = 'pending'`, so a late `complete` either wins (and the
   * row is kept) or finds no row and drops its copy; several api instances never take the same
   * row. Objects of the removed rows are deleted afterwards; a storage failure only leaks objects
   * under the meeting's prefix, which meeting deletion removes. Returns how many rows were removed.
   */
  async removeAbandonedUploads(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ABANDONED_AFTER_MS);
    const removed = await this.prisma.$queryRaw<
      { id: string; meetingId: string; storageKey: string }[]
    >`
      DELETE FROM meeting_files
      WHERE id IN (
        SELECT id FROM meeting_files
        WHERE upload_status = 'pending' AND created_at < ${cutoff}
        ORDER BY created_at
        LIMIT ${SWEEP_BATCH}
        FOR UPDATE SKIP LOCKED
      )
      AND upload_status = 'pending'
      RETURNING id, meeting_id AS "meetingId", storage_key AS "storageKey"`;
    if (removed.length === 0) return 0;

    try {
      const keys = new Set<string>();
      for (const file of removed) {
        keys.add(uploadKeyFor(file.meetingId, file.id));
        keys.add(file.storageKey);
        // Copies left by a `complete` that crashed between the copy and the row update.
        for (const key of await this.storage.listKeys(fileKeyPrefix(file.meetingId, file.id))) {
          keys.add(key);
        }
      }
      await this.storage.delete([...keys]);
    } catch (error) {
      this.logger.error(
        `Removed ${removed.length} abandoned upload(s) but not all their objects: ${String(error)}`,
      );
    }
    return removed.length;
  }

  /**
   * URLs of the preview and its thumbnail, or nulls while the file has no preview. Signing needs
   * no request to storage, so URLs per listed file are cheap.
   */
  private async presignPreviews(
    file: MeetingFile,
  ): Promise<{ previewUrl: string | null; thumbnailUrl: string | null }> {
    if (file.previewState !== 'ready' || !file.previewKey) {
      return { previewUrl: null, thumbnailUrl: null };
    }
    const signingDate = new Date(
      Math.floor(Date.now() / PREVIEW_SIGNING_WINDOW_MS) * PREVIEW_SIGNING_WINDOW_MS,
    );
    const sign = (key: string, suffix: string) =>
      this.storage.presignDownload(key, {
        fileName: `${file.originalName}${suffix}.webp`,
        contentType: 'image/webp',
        // Shown in <img>; WebP is an image type, never rendered as a document.
        inline: true,
        expiresIn: PREVIEW_TTL,
        signingDate,
        cacheControl: PREVIEW_CACHE_CONTROL,
      });
    const previewUrl = await sign(file.previewKey, '');
    const thumbnailUrl = file.previewThumbnailKey
      ? await sign(file.previewThumbnailKey, '-thumbnail')
      : previewUrl;
    return { previewUrl, thumbnailUrl };
  }

  private findFile(id: string): Promise<FileWithUploader | null> {
    return this.prisma.meetingFile.findUnique({ where: { id }, include: withUploader });
  }

  /**
   * Checks the final copy of an upload. Returns the error code to reject it with, or null.
   * The size is pinned by the upload policy, so the size checks are a safeguard.
   */
  private async checkStoredFile(file: MeetingFile, key: string): Promise<FileErrorCode | null> {
    const type = fileTypeFor(file.originalName, file.mimeType);
    if (!type) return 'unsupportedType';

    const object = await this.storage.head(key);
    if (!object || BigInt(object.size) !== file.size) return 'uploadIncomplete';
    if (object.size > SIZE_LIMITS[type.kind]) return 'fileTooLarge';

    const detected = await this.storage.detectMimeType(key);
    const sample = detected ? undefined : await this.storage.readFirstBytes(key, TEXT_SAMPLE_BYTES);
    const verdict = checkContent(type, contentMimeType(detected, sample));
    return verdict === 'ok' ? null : verdict;
  }

  /**
   * Removes a rejected upload: its objects first, then the row. When the objects cannot be
   * removed the row stays pending, so the abandoned-upload sweeper retries later instead of
   * leaving objects nobody knows about.
   */
  private async discard(file: MeetingFile, storageKey: string): Promise<void> {
    const removed = await this.deleteObjects([storageKey, uploadKeyFor(file.meetingId, file.id)]);
    if (!removed) return;
    await this.prisma.meetingFile.deleteMany({ where: { id: file.id, uploadStatus: 'pending' } });
  }

  /** Deletes objects, logging instead of failing the request. Returns whether it worked. */
  private async deleteObjects(keys: string[]): Promise<boolean> {
    try {
      await this.storage.delete(keys);
      return true;
    } catch (error) {
      this.logger.warn(`Could not delete objects ${keys.join(', ')}: ${String(error)}`);
      return false;
    }
  }
}
