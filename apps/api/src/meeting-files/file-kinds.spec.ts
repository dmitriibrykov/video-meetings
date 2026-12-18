import { checkContent, extensionOf, FILE_TYPES, fileTypeFor, SIZE_LIMITS } from './file-kinds.js';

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

    it('reports another allowed type as a mismatch', () => {
      expect(checkContent(pdf, 'image/png')).toBe('typeMismatch');
      expect(checkContent(pdf, 'text/plain')).toBe('typeMismatch');
    });

    it('reports a disallowed or unknown content as unsupported', () => {
      expect(checkContent(pdf, 'application/x-msdownload')).toBe('unsupportedType');
      expect(checkContent(pdf, undefined)).toBe('unsupportedType');
    });
  });
});
