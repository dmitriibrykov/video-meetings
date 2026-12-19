import 'server-only';

import { z } from 'zod';
import { apiFetch } from './dal';

/**
 * Where the file's background preview is: `pending` until the api's worker has rendered it,
 * `ready` with a `previewUrl`, `unsupported` for types without previews (audio, Office, text) and
 * `failed` when the content could not be rendered (the file itself stays downloadable).
 */
export type PreviewState = 'pending' | 'ready' | 'failed' | 'unsupported';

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
  previewState: PreviewState;
  /** A presigned URL (valid for an hour) of the WebP preview when `previewState` is `ready`. */
  previewUrl: string | null;
  /**
   * A presigned URL of a small square crop of the preview, for the list, when `ready` (the preview
   * itself for previews made before thumbnails existed). Both URLs stay the same for up to 15
   * minutes and may be cached by the browser, so refreshing the list does not reload the images.
   */
  thumbnailUrl: string | null;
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
