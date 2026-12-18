import { contentDisposition } from './content-disposition.js';

describe('contentDisposition', () => {
  it('keeps an ASCII name as is', () => {
    expect(contentDisposition('report.pdf')).toBe(
      `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`,
    );
  });

  it('encodes a Cyrillic name in filename* and replaces it in the ASCII fallback', () => {
    expect(contentDisposition('Отчёт.pdf')).toBe(
      `attachment; filename="_____.pdf"; filename*=UTF-8''%D0%9E%D1%82%D1%87%D1%91%D1%82.pdf`,
    );
  });

  it('strips quotes and backslashes from the fallback and encodes RFC 5987 specials', () => {
    expect(contentDisposition(`a "b"\\c'(1)*.txt`)).toBe(
      `attachment; filename="a _b__c'(1)*.txt"; filename*=UTF-8''a%20%22b%22%5Cc%27%281%29%2A.txt`,
    );
  });

  it('supports inline disposition', () => {
    expect(contentDisposition('clip.mp4', 'inline')).toMatch(/^inline; /);
  });
});
