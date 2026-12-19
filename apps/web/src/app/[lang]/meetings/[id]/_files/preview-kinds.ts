/**
 * How the meeting page opens a file, by its (canonical, api-assigned) MIME type: `view` shows
 * the preview image in the viewer (an image itself, or a PDF's first page), anything else is only
 * downloaded. The api renders previews of exactly these documents, so the two stay in step.
 */
export function isViewable(mimeType: string): boolean {
  return mimeType.startsWith('image/') || mimeType === 'application/pdf';
}
