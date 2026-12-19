import { Spinner } from '@heroui/react';
import { Play } from 'lucide-react';
import type { MeetingFile } from '@/lib/meeting-files';
import { FileIcon } from './file-icon';

/**
 * The square tile at the start of a file row: the preview's thumbnail when it is `ready`, a spinner
 * while it is `pending`, and the type icon when the type has no preview (`unsupported`) or it
 * could not be rendered (`failed`). A `<span>`, since it sits inside the viewer's `<button>`, which
 * may only contain inline content. Decorative: the row's name and state text describe the file.
 *
 * `interactive` is for a tile inside the viewer's trigger button (which carries the `group`
 * class): it darkens on hover, and a recording gets a play badge, so the tile reads as something
 * to open or play.
 */
export function FileThumbnail({
  file,
  interactive = false,
}: {
  file: Pick<MeetingFile, 'kind' | 'mimeType' | 'previewState' | 'thumbnailUrl'>;
  interactive?: boolean;
}) {
  const hover = interactive
    ? 'transition-[filter] duration-150 group-hover:brightness-90 motion-reduce:transition-none'
    : '';
  const base = `relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl ${hover}`;
  const badge =
    interactive && file.kind === 'recording' ? (
      <span className="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-black/65 text-white">
        <Play aria-hidden className="size-3 translate-x-px fill-current" />
      </span>
    ) : null;

  if (file.previewState === 'ready' && file.thumbnailUrl) {
    return (
      <span className={`${base} border border-border bg-surface-secondary`}>
        {/* A plain <img>: the presigned URL expires within the hour, so Next's image optimizer could
            not cache it; the browser does. `alt=""`: the file name sits next to it. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt=""
          // A PDF page is anchored at the top, where its title is; its middle is often blank.
          className={`size-full object-cover ${file.mimeType === 'application/pdf' ? 'object-top' : ''}`}
          decoding="async"
          loading="lazy"
          referrerPolicy="no-referrer"
          src={file.thumbnailUrl}
        />
        {badge}
      </span>
    );
  }

  return (
    <span className={`${base} bg-accent-soft text-accent-soft-foreground`}>
      {file.previewState === 'pending' ? (
        <Spinner aria-hidden color="current" size="sm" />
      ) : (
        <FileIcon className="size-6" mimeType={file.mimeType} />
      )}
      {file.previewState === 'pending' ? null : badge}
    </span>
  );
}
