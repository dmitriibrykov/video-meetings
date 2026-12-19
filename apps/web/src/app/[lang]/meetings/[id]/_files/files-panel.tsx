import { Alert, Card, Skeleton } from '@heroui/react';
import { buttonVariants } from '@heroui/styles';
import { Download, FolderOpen } from 'lucide-react';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { getMeetingFiles, type MeetingFile } from '@/lib/meeting-files';
import { DeleteFileButton } from './delete-file-button';
import { FileThumbnail } from './file-thumbnail';
import { FileViewer } from './file-viewer';
import { FileUpload } from './file-upload';
import { FilesAnnouncerProvider } from './files-announcer';
import { PendingPreviewsRefresh } from './pending-previews-refresh';
import { canOpen } from './preview-kinds';

const HEADING_ID = 'meeting-files-title';

/**
 * The files panel of a meeting: the upload control (client) and the list of uploaded files
 * (server). Calls the api on every request, so it renders inside `<Suspense>`. After an upload
 * the `completeUpload` action calls `refresh()`, which re-renders this list.
 */
export async function FilesPanel({ meetingId }: { meetingId: string }) {
  const files = await getMeetingFiles(meetingId);
  const t = await getTranslations('meeting.files');

  return (
    <Card className="min-w-0 p-6">
      <Card.Header>
        <div className="flex min-w-0 flex-col gap-1">
          {/* `h2`, not `Card.Title` (an `h3`): the page heading is the `h1` right above. */}
          {/* Focus lands here after a delete removes the focused row (`tabIndex={-1}`). */}
          <h2 className="text-lg font-semibold outline-none" id={HEADING_ID} tabIndex={-1}>
            {t('title')}
          </h2>
          <Card.Description>{t('description')}</Card.Description>
        </div>
      </Card.Header>
      <Card.Content className="flex flex-col gap-4">
        <FilesAnnouncerProvider headingId={HEADING_ID}>
          <FileUpload meetingId={meetingId} />
          {files ? (
            <FileList files={files} />
          ) : (
            <Alert role="alert" status="danger">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{t('loadError.title')}</Alert.Title>
                <Alert.Description>{t('loadError.description')}</Alert.Description>
              </Alert.Content>
            </Alert>
          )}
        </FilesAnnouncerProvider>
      </Card.Content>
    </Card>
  );
}

async function FileList({ files }: { files: MeetingFile[] }) {
  const t = await getTranslations('meeting.files');
  const format = await getFormatter();
  const locale = await getLocale();

  if (files.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-10 text-center">
        <FolderOpen aria-hidden className="size-8 text-muted" />
        <p className="font-medium">{t('emptyTitle')}</p>
        <p className="max-w-sm text-sm text-muted">{t('emptyDescription')}</p>
      </div>
    );
  }

  return (
    <>
      <PendingPreviewsRefresh
        pendingIds={files
          .filter((file) => file.previewState === 'pending')
          .map((file) => file.id)
          .sort()
          .join(',')}
      />
      <ul aria-label={t('listLabel')} className="flex flex-col divide-y divide-border">
        {files.map((file) => (
          <li key={file.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
            {canOpen(file) ? (
              <FileViewer
                downloadHref={downloadHref(locale, file)}
                file={file}
                thumbnail={<FileThumbnail interactive file={file} />}
              />
            ) : (
              <FileThumbnail file={file} />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {/* Wrapped, not truncated: a tooltip would hide the full name from keyboard users. */}
              <p className="font-medium [overflow-wrap:anywhere]">{file.name}</p>
              {file.previewState === 'pending' ? (
                <p className="text-sm text-muted">{t('preview.pending')}</p>
              ) : null}
              {/* Size and date on one line, the uploader on the next; below `md` the date gets its
                own line too, since it does not fit next to the size and the dot would dangle. */}
              <p className="flex items-center gap-x-2 text-sm text-muted max-md:flex-col max-md:items-start">
                <span className="tabular-nums">{formatSize(file.size, format.number)}</span>
                <span aria-hidden className="max-md:hidden">
                  ·
                </span>
                <time dateTime={file.uploadedAt ?? file.createdAt}>
                  {format.dateTime(new Date(file.uploadedAt ?? file.createdAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </time>
              </p>
              <p className="text-sm text-muted [overflow-wrap:anywhere]">{file.uploader.email}</p>
            </div>
            {/* Stacked below `md`, so the name and email keep room to wrap at word boundaries. */}
            <div className="flex shrink-0 gap-2 max-md:flex-col">
              {/* A plain link: the Route Handler redirects to a fresh presigned URL on each click. No
                `download` attribute: storage sends `Content-Disposition: attachment` anyway, and
                with it a 404 or the sign-in redirect would be saved as a file. */}
              <a
                aria-label={t('download', { name: file.name })}
                // 44px below `md` (touch target size), like the other controls of the panel.
                className={buttonVariants({
                  variant: 'tertiary',
                  isIconOnly: true,
                  className: 'shrink-0 max-md:size-11',
                })}
                href={downloadHref(locale, file)}
                title={t('download', { name: file.name })}
              >
                <Download aria-hidden className="size-4" />
              </a>
              {file.canDelete ? (
                <DeleteFileButton fileId={file.id} meetingId={file.meetingId} name={file.name} />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The redirecting download Route Handler: every request gets a fresh presigned URL. */
function downloadHref(locale: string, file: Pick<MeetingFile, 'id' | 'meetingId'>): string {
  return `/${locale}/meetings/${file.meetingId}/files/${file.id}/download`;
}

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;

/** `1.5 MB`, `12 KB`, … in the page's locale. Binary steps (1 KB = 1024 bytes), as OSes show. */
function formatSize(
  bytes: number,
  formatNumber: Awaited<ReturnType<typeof getFormatter>>['number'],
): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return formatNumber(value, {
    style: 'unit',
    unit: UNITS[unit],
    // `19 bytes`, not `19 byte`: the short form of `byte` has no plural in some locales.
    unitDisplay: unit === 0 ? 'long' : 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1,
  });
}

/** Same layout as `FilesPanel`, shown while the files load. */
export function FilesPanelSkeleton() {
  return <Skeleton className="h-64 rounded-3xl" />;
}
