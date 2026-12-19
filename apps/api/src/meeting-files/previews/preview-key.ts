/**
 * Where a file's preview image is stored. One fixed key per file, so deleting a file can remove
 * its preview even when the preview job has not recorded it in the row yet.
 */
export function previewKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/previews/${fileId}.webp`;
}

/** Where the small square crop of a file's preview, for the files list, is stored. Fixed too. */
export function thumbnailKeyFor(meetingId: string, fileId: string): string {
  return `meetings/${meetingId}/previews/${fileId}-thumb.webp`;
}
