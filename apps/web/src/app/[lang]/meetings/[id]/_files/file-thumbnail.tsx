import { Spinner } from '@heroui/react';
import type { MeetingFile } from '@/lib/meeting-files';
import { FileIcon } from './file-icon';

/**
 * The square tile at the start of a file row: the preview image when it is `ready`, a spinner
 * while it is `pending`, and the type icon when the type has no preview (`unsupported`) or it
 * could not be rendered (`failed`). Decorative: the row's name and state text describe the file.
 */
export function FileThumbnail({
  file,
  className = '',
}: {
  file: Pick<MeetingFile, 'mimeType' | 'previewState' | 'previewUrl'>;
  className?: string;
}) {
  const base = `flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl ${className}`;

  if (file.previewState === 'ready' && file.previewUrl) {
    return (
      <div className={`${base} border border-border bg-surface-secondary`}>
        {/* A plain <img>: the presigned URL expires within the hour and changes on every render,
            so Next's image optimizer could not cache it. `alt=""`: the file name sits next to it. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt=""
          className="size-full object-cover"
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={file.previewUrl}
        />
      </div>
    );
  }

  return (
    <div className={`${base} bg-accent-soft text-accent-soft-foreground`}>
      {file.previewState === 'pending' ? (
        <Spinner aria-hidden color="current" size="sm" />
      ) : (
        <FileIcon className="size-6" mimeType={file.mimeType} />
      )}
    </div>
  );
}
