/**
 * Client copy of the upload allowlist of the api (`apps/api/src/meeting-files/file-kinds.ts`, the
 * single source of truth): allowed extensions, their kinds, the MIME types browsers may report
 * for them and the size limit of each kind. It only saves a round trip for files the api would
 * reject anyway; the api checks everything again, including the real content. Keep the two in
 * sync.
 */

export type FileKind = 'document' | 'recording';

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export const SIZE_LIMITS: Record<FileKind, number> = {
  document: 100 * MB,
  recording: 2 * GB,
};

/** The largest file the api accepts of any kind. */
export const MAX_FILE_SIZE = Math.max(...Object.values(SIZE_LIMITS));

interface FileType {
  kind: FileKind;
  /** MIME types a browser may report for this extension (besides `application/octet-stream`). */
  declared: readonly string[];
}

const MP4_FAMILY = ['video/mp4', 'audio/mp4', 'audio/x-m4a', 'video/x-m4v'];
const documentType = (...declared: string[]): FileType => ({ kind: 'document', declared });
const recordingType = (...declared: string[]): FileType => ({ kind: 'recording', declared });
const officeXml = (subtype: string) =>
  documentType(`application/vnd.openxmlformats-officedocument.${subtype}`);

const jpeg = documentType('image/jpeg', 'image/pjpeg');
const md = documentType('text/markdown', 'text/x-markdown', 'text/plain');

/** Allowed extensions (lowercase, without the dot). */
const FILE_TYPES: Readonly<Record<string, FileType>> = {
  pdf: documentType('application/pdf', 'application/x-pdf'),
  png: documentType('image/png'),
  jpg: jpeg,
  jpeg,
  webp: documentType('image/webp'),
  txt: documentType('text/plain'),
  md,
  markdown: md,
  docx: officeXml('wordprocessingml.document'),
  pptx: officeXml('presentationml.presentation'),
  xlsx: officeXml('spreadsheetml.sheet'),
  mp4: recordingType(...MP4_FAMILY),
  m4a: recordingType(...MP4_FAMILY, 'audio/m4a'),
  webm: recordingType('video/webm', 'audio/webm'),
  mp3: recordingType('audio/mpeg', 'audio/mp3'),
  wav: recordingType('audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'),
};

/** Browsers leave `File.type` empty for types they do not know (e.g. `.md` on some systems). */
export const FALLBACK_MIME_TYPE = 'application/octet-stream';

/** For the file dialog's `accept`: it only filters the dialog, files can still be dropped. */
export const ACCEPTED_EXTENSIONS = Object.keys(FILE_TYPES).map((extension) => `.${extension}`);

/** The MIME type to report to the api: `File.type` without parameters, or the fallback. */
export function mimeTypeOf(file: Pick<File, 'type'>): string {
  return file.type.split(';')[0].trim().toLowerCase() || FALLBACK_MIME_TYPE;
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

export type FileCheck =
  | { ok: true; kind: FileKind }
  | { ok: false; code: 'fileEmpty' | 'unsupportedType' }
  | { ok: false; code: 'fileTooLarge'; kind: FileKind };

/** The checks the api runs when an upload is requested, minus the content checks. */
export function checkFile(file: Pick<File, 'name' | 'size' | 'type'>): FileCheck {
  const type = FILE_TYPES[extensionOf(file.name)];
  const mimeType = mimeTypeOf(file);
  if (!type || (mimeType !== FALLBACK_MIME_TYPE && !type.declared.includes(mimeType))) {
    return { ok: false, code: 'unsupportedType' };
  }
  if (file.size === 0) return { ok: false, code: 'fileEmpty' };
  if (file.size > SIZE_LIMITS[type.kind])
    return { ok: false, code: 'fileTooLarge', kind: type.kind };
  return { ok: true, kind: type.kind };
}
