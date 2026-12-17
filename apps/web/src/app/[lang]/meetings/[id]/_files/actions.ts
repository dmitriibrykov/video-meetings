'use server';

import { hasLocale } from 'next-intl';
import { refresh } from 'next/cache';
import routing from '@/i18n/routing';
import { apiFetch } from '@/lib/dal';
import { isUuid, type MeetingFile, type PresignedUpload } from '@/lib/meeting-files';
import { fileMetaSchema, type FileMeta, type FilesErrorCode } from './schema';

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
  if (response.status === 404) return { error: 'notFound' };
  if (!response.ok) return { error: 'unexpected' };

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
  if (response.status === 404) return { error: 'notFound' };
  if (response.status === 409) return { error: 'uploadIncomplete' };
  if (!response.ok) return { error: 'unexpected' };

  refresh();
  return { ok: true };
}
