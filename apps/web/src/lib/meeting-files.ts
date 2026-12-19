import 'server-only';

import { z } from 'zod';
import { apiFetch } from './dal';

/**
 * A meeting file as the api returns it (`MeetingFileDto` in `apps/api/src/meeting-files`).
 * Dates are ISO 8601 strings; `size` is in bytes.
 */
export interface MeetingFile {
  id: string;
  meetingId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'document' | 'recording';
  previewState: 'pending' | 'ready' | 'failed' | 'unsupported';
  uploader: { id: string; email: string };
  /** Whether the current user may delete it: the uploader or the meeting owner. */
  canDelete: boolean;
  uploadedAt: string | null;
  createdAt: string;
}

/**
 * A presigned POST: the browser sends a multipart form to `url` with `fields` first and the
 * file last. It carries an S3 policy and signature, not the user's access token, so it is safe
 * to hand to client JS.
 */
export interface PresignedUpload {
  url: string;
  fields: Record<string, string>;
}

/** Meeting and file ids are UUIDs; anything else cannot exist, so it never reaches the api. */
export const isUuid = (value: unknown): value is string => z.uuid().safeParse(value).success;

/**
 * `GET /meetings/:id/files`: the meeting's uploaded files, newest first. Redirects to sign-in
 * without a valid session (see `apiFetch`); `null` means the api is unavailable or failed.
 */
export async function getMeetingFiles(meetingId: string): Promise<MeetingFile[] | null> {
  if (!isUuid(meetingId)) return null;
  const response = await apiFetch(`/meetings/${meetingId}/files`);
  if (!response?.ok) return null;
  return (await response.json()) as MeetingFile[];
}
