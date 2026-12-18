import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * Stable error codes of the files api. The web translates them, so never rename one; add a new
 * code instead. 404 has no code: a missing meeting or file looks the same as one the user cannot
 * see.
 */
export const FILE_ERRORS = {
  /** The declared size is over the limit of the file's kind. */
  fileTooLarge: HttpStatus.PAYLOAD_TOO_LARGE,
  /** The extension or reported MIME type is not allowed, or the content is not an allowed type. */
  unsupportedType: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  /** The content is an allowed type, but not the one the extension says. */
  typeMismatch: HttpStatus.UNPROCESSABLE_ENTITY,
  /** `complete` was called before the object arrived in storage, or with another size. */
  uploadIncomplete: HttpStatus.CONFLICT,
  /** Deleting a file the user did not upload in a meeting they do not own. */
  forbidden: HttpStatus.FORBIDDEN,
} as const;

export type FileErrorCode = keyof typeof FILE_ERRORS;

const MESSAGES: Record<FileErrorCode, string> = {
  fileTooLarge: 'The file is larger than allowed for its type',
  unsupportedType: 'This file type is not supported',
  typeMismatch: 'The file content does not match its extension',
  uploadIncomplete: 'The file has not been uploaded to storage',
  forbidden: 'Only the uploader or the meeting owner can do this',
};

/** An HTTP error whose body is `{ code, message, statusCode }`; Nest's default filter sends it. */
export function fileError(code: FileErrorCode): HttpException {
  const status = FILE_ERRORS[code];
  return new HttpException({ code, message: MESSAGES[code], statusCode: status }, status);
}
