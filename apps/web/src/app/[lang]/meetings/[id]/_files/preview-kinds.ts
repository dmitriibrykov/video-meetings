import type { MeetingFile } from '@/lib/meeting-files';

/**
 * Whether the meeting page opens a file in its viewer, by kind and (canonical, api-assigned) MIME
 * type: recordings play there, images and PDFs show their preview image (the image itself, or a
 * PDF's first page; the api renders previews of exactly these documents). Other documents (Office,
 * text) are only downloaded.
 */
export function canOpen(file: Pick<MeetingFile, 'kind' | 'mimeType'>): boolean {
  return (
    file.kind === 'recording' ||
    file.mimeType.startsWith('image/') ||
    file.mimeType === 'application/pdf'
  );
}
