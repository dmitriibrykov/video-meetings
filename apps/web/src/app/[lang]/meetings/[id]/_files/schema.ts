import { z } from 'zod';

/** Mirrors `MAX_FILE_SIZE` of the api (`apps/api/src/meeting-files/meeting-files.schemas.ts`). */
export const MAX_FILE_SIZE = 2 * 1024 ** 3;
export const FILE_NAME_MAX_LENGTH = 255;

/** Browsers leave `File.type` empty for types they do not know (e.g. `.md` on some systems). */
export const FALLBACK_MIME_TYPE = 'application/octet-stream';

/**
 * Error codes of the files panel: returned by the Server Actions, or set by the client when the
 * upload to storage fails. Each one is a key in the `meeting.files.errors` namespace.
 */
export type FilesErrorCode =
  | 'fileEmpty'
  | 'fileTooLarge'
  | 'invalidInput'
  | 'notFound'
  | 'uploadFailed'
  | 'uploadIncomplete'
  | 'serverUnavailable'
  | 'unexpected'
  | 'corruptedRequest';

/** What the client tells the api about a file before uploading it. Mirrors `createFileSchema`. */
export const fileMetaSchema = z.object(
  {
    name: z
      .string('invalidInput')
      .trim()
      .min(1, 'invalidInput')
      .max(FILE_NAME_MAX_LENGTH, 'invalidInput'),
    size: z.int('invalidInput').positive('fileEmpty').max(MAX_FILE_SIZE, 'fileTooLarge'),
    mimeType: z
      .string('invalidInput')
      .trim()
      .toLowerCase()
      .max(255, 'invalidInput')
      .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/, 'invalidInput'),
  },
  // Every message is a `FilesErrorCode`, even for a request that is not an object at all.
  'invalidInput',
);

export type FileMeta = z.input<typeof fileMetaSchema>;
