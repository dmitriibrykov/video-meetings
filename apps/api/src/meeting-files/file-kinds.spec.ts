import { fileTypeFromBuffer } from 'file-type';
import {
  checkContent,
  contentMimeType,
  extensionOf,
  FILE_TYPES,
  fileTypeFor,
  isUtf8Text,
  SIZE_LIMITS,
} from './file-kinds.js';
import { SAMPLES } from '../../test/file-samples.js';

describe('file kinds', () => {
  it('limits documents to 100 MB and recordings to 2 GB', () => {
    expect(SIZE_LIMITS).toEqual({ document: 100 * 1024 ** 2, recording: 2 * 1024 ** 3 });
  });

  it.each([
    ['Отчёт.PDF', 'pdf'],
    ['archive.tar.gz', 'gz'],
    ['.env', ''],
    ['README', ''],
  ])('extensionOf(%s) is "%s"', (name, ext) => {
    expect(extensionOf(name)).toBe(ext);
  });

  describe('fileTypeFor', () => {
    it.each([
      ['report.pdf', 'application/pdf', 'document', 'application/pdf'],
      ['photo.JPG', 'image/jpeg', 'document', 'image/jpeg'],
      ['photo.jpeg', 'image/jpeg', 'document', 'image/jpeg'],
      ['shot.png', 'image/png', 'document', 'image/png'],
      ['shot.webp', 'image/webp', 'document', 'image/webp'],
      ['notes.txt', 'text/plain', 'document', 'text/plain'],
      ['notes.md', 'text/markdown', 'document', 'text/markdown'],
      ['notes.md', 'text/plain', 'document', 'text/markdown'],
      ['notes.md', 'application/octet-stream', 'document', 'text/markdown'],
      [
        'spec.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'document',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ],
      [
        'deck.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'document',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ],
      [
        'budget.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      ['call.mp4', 'video/mp4', 'recording', 'video/mp4'],
      ['call.webm', 'video/webm', 'recording', 'video/webm'],
      ['voice.webm', 'audio/webm', 'recording', 'video/webm'],
      ['voice.mp3', 'audio/mpeg', 'recording', 'audio/mpeg'],
      ['voice.m4a', 'audio/x-m4a', 'recording', 'audio/mp4'],
      ['voice.wav', 'audio/x-wav', 'recording', 'audio/wav'],
    ])('accepts %s reported as %s: %s stored as %s', (name, declared, kind, mimeType) => {
      expect(fileTypeFor(name, declared)).toMatchObject({ kind, mimeType });
    });

    it.each([
      ['setup.exe', 'application/x-msdownload'],
      ['page.html', 'text/html'],
      ['logo.svg', 'image/svg+xml'],
      ['movie.mov', 'video/quicktime'],
      ['README', 'text/plain'],
      ['report.pdf', 'image/png'],
      ['call.mp4', 'application/pdf'],
    ])('rejects %s reported as %s', (name, declared) => {
      expect(fileTypeFor(name, declared)).toBeNull();
    });
  });

  describe('checkContent', () => {
    const pdf = FILE_TYPES.pdf!;
    const m4a = FILE_TYPES.m4a!;
    const md = FILE_TYPES.md!;

    it('accepts the content of the expected type', () => {
      expect(checkContent(pdf, 'application/pdf')).toBe('ok');
      expect(checkContent(md, 'text/plain')).toBe('ok');
    });

    it('accepts any member of the MP4 family for an MP4 container', () => {
      expect(checkContent(m4a, 'video/mp4')).toBe('ok');
      expect(checkContent(FILE_TYPES.mp4!, 'audio/x-m4a')).toBe('ok');
    });

    it('accepts 3GP and QuickTime brands of real phone and Mac recordings', () => {
      expect(checkContent(FILE_TYPES.mp4!, 'video/3gpp')).toBe('ok');
      expect(checkContent(m4a, 'video/3gpp')).toBe('ok');
      expect(checkContent(FILE_TYPES.mp4!, 'video/quicktime')).toBe('ok');
    });

    it('accepts an animated PNG as a PNG', () => {
      expect(checkContent(FILE_TYPES.png!, 'image/apng')).toBe('ok');
    });

    it('reports another allowed type as a mismatch', () => {
      expect(checkContent(pdf, 'image/png')).toBe('typeMismatch');
      expect(checkContent(pdf, 'text/plain')).toBe('typeMismatch');
    });

    it('reports a disallowed or unknown content as unsupported', () => {
      expect(checkContent(pdf, 'application/x-msdownload')).toBe('unsupportedType');
      expect(checkContent(pdf, undefined)).toBe('unsupportedType');
    });
  });

  describe('isUtf8Text', () => {
    it('accepts ASCII and Cyrillic text', () => {
      expect(isUtf8Text(Buffer.from('# Notes\n\nПривет, мир'))).toBe(true);
    });

    it('accepts a multi-byte character cut off at the end of the sample', () => {
      const bytes = Buffer.from('Привет');
      expect(isUtf8Text(bytes.subarray(0, bytes.length - 1))).toBe(true);
    });

    it.each([
      ['a NUL byte', Buffer.from('abc\0def')],
      ['invalid UTF-8', Buffer.from([0x61, 0xff, 0xfe, 0x62])],
    ])('rejects %s', (_case, bytes) => {
      expect(isUtf8Text(bytes)).toBe(false);
    });
  });

  // Real detection on minimal samples of each type, so a file-type upgrade that changes a MIME
  // type breaks here and not in production.
  describe('with file-type', () => {
    const allowed = Object.entries(SAMPLES).filter(([ext]) => ext !== 'exe');

    it.each(allowed)('accepts a %s sample', async (ext, bytes) => {
      const content = contentMimeType((await fileTypeFromBuffer(bytes))?.mime, bytes);
      expect(checkContent(FILE_TYPES[ext]!, content)).toBe('ok');
    });

    it('treats random bytes as unsupported, not as text', async () => {
      const bytes = Buffer.from([0x00, 0xff, 0x13, 0x37, 0x00, 0xfe]);
      const content = contentMimeType((await fileTypeFromBuffer(bytes))?.mime, bytes);
      expect(checkContent(FILE_TYPES.txt!, content)).toBe('unsupportedType');
    });

    it('rejects a Windows executable named .pdf as unsupported', async () => {
      const detected = (await fileTypeFromBuffer(SAMPLES.exe))?.mime;
      expect(checkContent(FILE_TYPES.pdf!, detected)).toBe('unsupportedType');
    });

    it('rejects a PNG named .pdf as a mismatch', async () => {
      const detected = (await fileTypeFromBuffer(SAMPLES.png))?.mime;
      expect(checkContent(FILE_TYPES.pdf!, detected)).toBe('typeMismatch');
    });
  });
});
