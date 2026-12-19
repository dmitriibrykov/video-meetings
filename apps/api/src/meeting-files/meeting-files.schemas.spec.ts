import { createFileSchema } from './meeting-files.schemas.js';

describe('createFileSchema', () => {
  const valid = { name: ' Отчёт.pdf ', size: 5_000_000, mimeType: 'Application/PDF' };

  it('trims the name and lowercases the MIME type', () => {
    expect(createFileSchema.parse(valid)).toEqual({
      name: 'Отчёт.pdf',
      size: 5_000_000,
      mimeType: 'application/pdf',
    });
  });

  it('accepts a vendor MIME type', () => {
    const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect(createFileSchema.safeParse({ ...valid, mimeType }).success).toBe(true);
  });

  it('leaves the size limit to the service', () => {
    expect(createFileSchema.safeParse({ ...valid, size: 3 * 1024 ** 3 }).success).toBe(true);
  });

  it.each([
    { name: '' },
    { name: 'a'.repeat(256) },
    { size: 0 },
    { size: 1.5 },
    { size: Number.MAX_SAFE_INTEGER + 1 },
    { mimeType: '' },
    { mimeType: 'pdf' },
    { mimeType: 'text/plain; charset=utf-8' },
  ])('rejects %o', (override) => {
    expect(createFileSchema.safeParse({ ...valid, ...override }).success).toBe(false);
  });
});
