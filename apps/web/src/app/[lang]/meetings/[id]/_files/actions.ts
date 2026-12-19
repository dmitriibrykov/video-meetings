'use server';

import { hasLocale } from 'next-intl';
import { refresh } from 'next/cache';
import routing from '@/i18n/routing';
import { apiFetch } from '@/lib/dal';
import { isUuid, type MeetingFile, type PresignedUpload } from '@/lib/meeting-files';
import {
  API_ERROR_CODES,
  fileMetaSchema,
  type ApiErrorCode,
  type FileMeta,
  type FilesErrorCode,
} from './schema';

/**
 * Server Actions of the files panel. They send only small JSON to the api: the file bytes go
 * from the browser straight to storage through the presigned POST, never through Next.
 * `locale` is bound on the client and the ids come from the page; all of it arrives over the
 * network, so it is validated here. On a 401 `apiFetch` redirects to sign-in.
 */

export type StartUploadResult =
  { fileId: string; upload: PresignedUpload } | { error: FilesErrorCode };

export type CompleteUploadResult = { ok: true } | { error: FilesErrorCode };

/** `POST /meetings/:id/files`: creates a pending file and returns where to upload its bytes. */
export async function startUpload(
  locale: unknown,
  meetingId: unknown,
  meta: FileMeta,
): Promise<StartUploadResult> {
  if (!hasLocale(routing.locales, locale) || !isUuid(meetingId)) {
    return { error: 'corruptedRequest' };
  }

  const parsed = fileMetaSchema.safeParse(meta);
  if (!parsed.success) {
    return { error: parsed.error.issues[0].message as FilesErrorCode };
  }

  const response = await apiFetch(
    `/meetings/${meetingId}/files`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
    },
    locale,
  );
  if (!response) return { error: 'serverUnavailable' };
  if (response.status === 400) return { error: 'invalidInput' };
  if (!response.ok) return { error: await errorCodeOf(response) };

  const { file, upload } = (await response.json()) as {
    file: MeetingFile;
    upload: PresignedUpload;
  };
  return { fileId: file.id, upload };
}

/**
 * `POST /meetings/:id/files/:fileId/complete`, after the browser has uploaded the bytes. On
 * success the page re-renders, so the list includes the new file.
 */
export async function completeUpload(
  locale: unknown,
  meetingId: unknown,
  fileId: unknown,
): Promise<CompleteUploadResult> {
  if (!hasLocale(routing.locales, locale) || !isUuid(meetingId) || !isUuid(fileId)) {
    return { error: 'corruptedRequest' };
  }

  const response = await apiFetch(
    `/meetings/${meetingId}/files/${fileId}/complete`,
    { method: 'POST' },
    locale,
  );
  if (!response) return { error: 'serverUnavailable' };
  if (!response.ok) return { error: await errorCodeOf(response) };

  refresh();
  return { ok: true };
}

export type DeleteFileResult = { ok: true } | { error: FilesErrorCode };

/**
 * `DELETE /meetings/:id/files/:fileId`, for the uploader or the meeting owner (the api answers
 * 403 `forbidden` to anyone else). After a delete, or when the file is already gone (404), the page
 * re-renders, so the list drops it.
 */
export async function deleteFile(
  locale: unknown,
  meetingId: unknown,
  fileId: unknown,
): Promise<DeleteFileResult> {
  if (!hasLocale(routing.locales, locale) || !isUuid(meetingId) || !isUuid(fileId)) {
    return { error: 'corruptedRequest' };
  }

  const response = await apiFetch(
    `/meetings/${meetingId}/files/${fileId}`,
    { method: 'DELETE' },
    locale,
  );
  if (!response) return { error: 'serverUnavailable' };
  if (response.ok || response.status === 404) refresh();
  if (response.ok) return { ok: true };
  return { error: await errorCodeOf(response) };
}

/**
 * The panel's error code for a failed api response: the api's stable `{ code }` (413
 * `fileTooLarge`, 415 `unsupportedType`, 422 `typeMismatch`, …), `notFound` for a 404 (which has
 * no code), a code guessed from the status for an answer without one, `unexpected` otherwise.
 */
async function errorCodeOf(response: Response): Promise<FilesErrorCode> {
  if (response.status === 404) return 'notFound';
  const body: unknown = await response.json().catch(() => null);
  const code = typeof body === 'object' && body !== null && 'code' in body ? body.code : null;
  if (API_ERROR_CODES.includes(code as ApiErrorCode)) return code as ApiErrorCode;
  // No code of ours: an answer from a proxy or gateway in front of the api.
  if (response.status === 413) return 'fileTooLarge';
  if (response.status >= 502 && response.status <= 504) return 'serverUnavailable';
  return 'unexpected';
}

export type PlaybackUrlResult = { url: string } | { error: FilesErrorCode };

/**
 * `GET /meetings/:id/files/:fileId/playback`: a presigned URL a `<video>` or `<audio>` element
 * plays the recording from (inline, valid for hours, with Range support for seeking). Asked for
 * when the player opens, and again when the URL expires mid-playback. Carries an S3 signature,
 * not the access token, so it may reach the browser.
 */
export async function getPlaybackUrl(
  locale: unknown,
  meetingId: unknown,
  fileId: unknown,
): Promise<PlaybackUrlResult> {
  if (!hasLocale(routing.locales, locale) || !isUuid(meetingId) || !isUuid(fileId)) {
    return { error: 'corruptedRequest' };
  }

  const response = await apiFetch(`/meetings/${meetingId}/files/${fileId}/playback`, {}, locale);
  if (!response) return { error: 'serverUnavailable' };
  if (!response.ok) return { error: await errorCodeOf(response) };
  const { url } = (await response.json()) as { url: string };
  return { url };
}
