import type { MeetingFileKind } from '../generated/prisma/client.js';

/**
 * The single source of truth for what can be uploaded: allowed extensions, their kinds, the MIME
 * types browsers may report for them and the size limit of each kind. The web keeps a copy for
 * client-side checks; keep the two in sync.
 */

const MB = 1024 ** 2;
const GB = 1024 ** 3;

export const SIZE_LIMITS: Record<MeetingFileKind, number> = {
  document: 100 * MB,
  recording: 2 * GB,
};

/** The MP4 container family: the `ftyp` brand often does not tell audio from video. */
const MP4_FAMILY = ['video/mp4', 'audio/mp4', 'audio/x-m4a', 'video/x-m4v'];
/**
 * Brands `file-type` reports for real `.mp4`/`.m4a` recordings outside `MP4_FAMILY`: 3GP from
 * phone cameras and voice recorders, `qt  ` from QuickTime exports. Same ISO BMFF container;
 * they are stored and served with the canonical type, as attachments.
 */
const MP4_DETECTED = [...MP4_FAMILY, 'video/3gpp', 'video/3gpp2', 'video/quicktime'];

export interface FileType {
  kind: MeetingFileKind;
  /** The MIME type the file is stored and served with, whatever the browser reported. */
  mimeType: string;
  /** MIME types a browser may report for this extension (besides `application/octet-stream`). */
  declared: readonly string[];
  /**
   * MIME types `file-type` may detect from the content of a valid file. `text/plain` stands for
   * "no magic bytes, valid UTF-8 text" (see `detectedMimeType`).
   */
  detected: readonly string[];
}

const pdf: FileType = {
  kind: 'document',
  mimeType: 'application/pdf',
  declared: ['application/pdf', 'application/x-pdf'],
  detected: ['application/pdf'],
};
const png: FileType = {
  kind: 'document',
  mimeType: 'image/png',
  declared: ['image/png'],
  // An animated PNG is still a PNG.
  detected: ['image/png', 'image/apng'],
};
const jpeg: FileType = {
  kind: 'document',
  mimeType: 'image/jpeg',
  declared: ['image/jpeg', 'image/pjpeg'],
  detected: ['image/jpeg'],
};
const webp: FileType = {
  kind: 'document',
  mimeType: 'image/webp',
  declared: ['image/webp'],
  detected: ['image/webp'],
};
const txt: FileType = {
  kind: 'document',
  mimeType: 'text/plain',
  declared: ['text/plain'],
  detected: ['text/plain'],
};
const md: FileType = {
  kind: 'document',
  mimeType: 'text/markdown',
  declared: ['text/markdown', 'text/x-markdown', 'text/plain'],
  detected: ['text/plain'],
};
const officeXml = (subtype: string): FileType => {
  const mimeType = `application/vnd.openxmlformats-officedocument.${subtype}`;
  return { kind: 'document', mimeType, declared: [mimeType], detected: [mimeType] };
};
const mp4: FileType = {
  kind: 'recording',
  mimeType: 'video/mp4',
  declared: MP4_FAMILY,
  detected: MP4_DETECTED,
};
const m4a: FileType = {
  kind: 'recording',
  mimeType: 'audio/mp4',
  declared: [...MP4_FAMILY, 'audio/m4a'],
  detected: MP4_DETECTED,
};
const webm: FileType = {
  kind: 'recording',
  mimeType: 'video/webm',
  declared: ['video/webm', 'audio/webm'],
  detected: ['video/webm', 'audio/webm'],
};
const mp3: FileType = {
  kind: 'recording',
  mimeType: 'audio/mpeg',
  declared: ['audio/mpeg', 'audio/mp3'],
  detected: ['audio/mpeg'],
};
const wav: FileType = {
  kind: 'recording',
  mimeType: 'audio/wav',
  declared: ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
  detected: ['audio/wav', 'audio/vnd.wave', 'audio/x-wav'],
};

/** Allowed extensions (lowercase, without the dot). */
export const FILE_TYPES: Readonly<Record<string, FileType>> = {
  pdf,
  png,
  jpg: jpeg,
  jpeg,
  webp,
  txt,
  md,
  markdown: md,
  docx: officeXml('wordprocessingml.document'),
  pptx: officeXml('presentationml.presentation'),
  xlsx: officeXml('spreadsheetml.sheet'),
  mp4,
  m4a,
  webm,
  mp3,
  wav,
};

/** What browsers report when they do not know a type (e.g. `.md` on some systems). */
const UNKNOWN_MIME = 'application/octet-stream';

/** Every MIME type some allowed file may be detected as. */
const ALLOWED_DETECTED = new Set(Object.values(FILE_TYPES).flatMap((type) => type.detected));

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

/**
 * The file type for a requested upload, or null when the extension is not allowed or the
 * reported MIME type contradicts it.
 */
export function fileTypeFor(fileName: string, declaredMimeType: string): FileType | null {
  const type = FILE_TYPES[extensionOf(fileName)];
  if (!type) return null;
  const mime = declaredMimeType.toLowerCase();
  return mime === UNKNOWN_MIME || type.declared.includes(mime) ? type : null;
}

export type ContentVerdict = 'ok' | 'typeMismatch' | 'unsupportedType';

/**
 * Compares what the content turned out to be with the type chosen from the extension.
 * Another allowed type (a PNG named `.pdf`) is a mismatch; anything else (an `.exe` named `.pdf`,
 * random bytes) is unsupported.
 */
export function checkContent(type: FileType, detectedMimeType: string | undefined): ContentVerdict {
  if (detectedMimeType && type.detected.includes(detectedMimeType)) return 'ok';
  if (detectedMimeType && ALLOWED_DETECTED.has(detectedMimeType)) return 'typeMismatch';
  return 'unsupportedType';
}

/** Bytes read from the start of a file without magic bytes to decide whether it is text. */
export const TEXT_SAMPLE_BYTES = 64 * 1024;

/**
 * Whether a sample from the start of a file looks like UTF-8 text (TXT and MD have no magic
 * bytes): valid UTF-8 and no NUL bytes. A multi-byte character cut off at the end of the sample is
 * not an error.
 */
export function isUtf8Text(sample: Uint8Array): boolean {
  if (sample.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * What the content is, for `checkContent`: the detected MIME type, or `text/plain` when nothing
 * was detected and the sample (read only in that case) is UTF-8 text.
 */
export function contentMimeType(
  detected: string | undefined,
  textSample: Uint8Array | undefined,
): string | undefined {
  if (detected) return detected;
  return textSample && isUtf8Text(textSample) ? 'text/plain' : undefined;
}
