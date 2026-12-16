/** RFC 5987 encoding: encodeURIComponent leaves `'()*` alone, which are not attr-chars. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Builds a Content-Disposition header (RFC 6266) that keeps non-ASCII file names:
 * an ASCII `filename` fallback for old clients plus `filename*` with the UTF-8 name.
 */
export function contentDisposition(
  fileName: string,
  type: 'attachment' | 'inline' = 'attachment',
): string {
  const fallback =
    fileName
      // Non-printable-ASCII → `_`; quotes and backslashes would break the quoted-string.
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\]/g, '_')
      .trim() || 'file';
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(fileName)}`;
}
