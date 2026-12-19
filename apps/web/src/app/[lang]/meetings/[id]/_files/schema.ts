import { z } from 'zod';
import { MAX_FILE_SIZE } from './file-kinds';

export const FILE_NAME_MAX_LENGTH = 255;

/**
 * Error codes the api returns in its `{ code }` body (`apps/api/src/meeting-files/file-errors.ts`)
 * and the panel translates.
 */
export const API_ERROR_CODES = [
  'fileTooLarge',
  'unsupportedType',
  'typeMismatch',
  'uploadIncomplete',
  'forbidden',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/**
 * Error codes of the files panel: returned by the Server Actions, or set by the client when its
 * own checks or the upload to storage fail. Each one is a key in the `meeting.files.errors`
 * namespace.
 */
export type FilesErrorCode =
  | ApiErrorCode
  | 'fileEmpty'
  | 'multipleFiles'
  | 'notAFile'
  | 'invalidInput'
  | 'notFound'
  | 'uploadFailed'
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
