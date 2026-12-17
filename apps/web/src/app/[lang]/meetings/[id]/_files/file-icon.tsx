import {
  File,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
} from 'lucide-react';

/** The type icon of a file in the list, chosen from its MIME type. Decorative: the name says it. */
export function FileIcon({ mimeType, className }: { mimeType: string; className?: string }) {
  const props = { 'aria-hidden': true, className };

  if (mimeType.startsWith('image/')) return <FileImage {...props} />;
  if (mimeType.startsWith('video/')) return <FileVideo {...props} />;
  if (mimeType.startsWith('audio/')) return <FileAudio {...props} />;
  if (mimeType.includes('spreadsheet')) return <FileSpreadsheet {...props} />;
  if (mimeType.includes('presentation')) return <Presentation {...props} />;
  if (
    mimeType === 'application/pdf' ||
    mimeType.startsWith('text/') ||
    mimeType.includes('wordprocessing')
  ) {
    return <FileText {...props} />;
  }
  return <File {...props} />;
}
