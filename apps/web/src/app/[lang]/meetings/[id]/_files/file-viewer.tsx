'use client';

import { Alert, Button, Modal, Spinner } from '@heroui/react';
import { buttonVariants } from '@heroui/styles';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import type { MeetingFile } from '@/lib/meeting-files';
import { MediaPlayer } from './media-player';

type ViewerFile = Pick<
  MeetingFile,
  'id' | 'meetingId' | 'name' | 'mimeType' | 'kind' | 'previewState' | 'previewUrl'
>;

/**
 * The thumbnail of a file the page can open (see `canOpen`) as a button that opens the viewer, a
 * modal with:
 * - for an image or PDF, the large preview, or a fallback when it is not there (still rendering,
 *   or failed). The list refreshes itself while a preview is pending, so an open viewer gets the
 *   image as soon as the api's worker has rendered it;
 * - for a recording, the player (`MediaPlayer`), with the poster frame for a video.
 *
 * The file can be downloaded from the viewer either way. `thumbnail` is the tile the list shows.
 */
export function FileViewer({
  file,
  downloadHref,
  thumbnail,
}: {
  file: ViewerFile;
  downloadHref: string;
  thumbnail: ReactNode;
}) {
  const t = useTranslations('meeting.files.preview');
  const isRecording = file.kind === 'recording';

  return (
    <Modal>
      <Button
        aria-label={t(isRecording ? 'play' : 'open', { name: file.name })}
        className="group size-auto shrink-0 rounded-xl p-0"
        variant="ghost"
      >
        {thumbnail}
      </Button>
      <Modal.Backdrop>
        <Modal.Container placement="center" size="lg">
          <Modal.Dialog>
            <Modal.CloseTrigger aria-label={t('close')} />
            <Modal.Header>
              {/* Room on the right for the close button, which sits over the header. */}
              <Modal.Heading className="pr-8 [overflow-wrap:anywhere]">{file.name}</Modal.Heading>
              {file.mimeType === 'application/pdf' && file.previewState === 'ready' ? (
                <p className="mt-1.5 text-sm leading-5 text-muted">{t('firstPage')}</p>
              ) : null}
            </Modal.Header>
            <Modal.Body>
              {/* Mounted while the modal is open: closing it stops playback. */}
              {isRecording ? (
                <MediaPlayer
                  fileId={file.id}
                  meetingId={file.meetingId}
                  mimeType={file.mimeType}
                  name={file.name}
                  posterUrl={file.previewState === 'ready' ? file.previewUrl : null}
                />
              ) : (
                <PreviewContent file={file} />
              )}
            </Modal.Body>
            <Modal.Footer>
              <Button className="max-md:h-11" slot="close" variant="tertiary">
                {t('close')}
              </Button>
              {/* A plain link to the redirecting Route Handler, like the list's download link. */}
              <a
                className={buttonVariants({ variant: 'primary', className: 'max-md:h-11' })}
                href={downloadHref}
              >
                <Download aria-hidden className="size-4" />
                {t('download')}
              </a>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

/**
 * The preview of an image or PDF, a "being prepared" note while it is `pending`, or a fallback.
 * The list refreshes itself while a preview is pending, so the state can change while the viewer
 * is open; a status region that stays mounted announces the change, since an element that only
 * appears with the new content would not be read.
 */
function PreviewContent({ file }: { file: ViewerFile }) {
  const t = useTranslations('meeting.files.preview');
  const [announcement, setAnnouncement] = useState('');
  const [previousState, setPreviousState] = useState(file.previewState);
  if (previousState !== file.previewState) {
    setPreviousState(file.previewState);
    if (previousState === 'pending') {
      setAnnouncement(
        file.previewState === 'ready' ? t('readyAnnouncement') : t('unavailableTitle'),
      );
    }
  }

  return (
    <>
      <p className="sr-only" role="status">
        {announcement}
      </p>
      <PreviewBody file={file} />
    </>
  );
}

function PreviewBody({ file }: { file: ViewerFile }) {
  const t = useTranslations('meeting.files.preview');

  if (file.previewState === 'ready' && file.previewUrl) {
    return (
      <PreviewImage
        alt={t(file.mimeType === 'application/pdf' ? 'pageAlt' : 'imageAlt', { name: file.name })}
        src={file.previewUrl}
      />
    );
  }

  if (file.previewState === 'pending') {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border px-4 py-12 text-center">
        <Spinner aria-hidden />
        <p className="text-sm text-muted">{t('pendingDescription')}</p>
      </div>
    );
  }

  return (
    <Alert status="warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{t('unavailableTitle')}</Alert.Title>
        <Alert.Description>{t('unavailableDescription')}</Alert.Description>
      </Alert.Content>
    </Alert>
  );
}

/**
 * The large preview image. Until it has loaded, the frame keeps a minimum height with a spinner,
 * so the dialog does not jump from a sliver to full size. It is not reset when `src` changes (a
 * refresh in a new 15-minute signing window gives a new URL): the browser keeps showing the old
 * image until the new one is in.
 */
function PreviewImage({ src, alt }: { src: string; alt: string }) {
  const [loaded, setLoaded] = useState(false);

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-2xl border border-border bg-surface-secondary ${loaded ? '' : 'min-h-64'}`}
    >
      {loaded ? null : <Spinner aria-hidden className="absolute" />}
      {/* eslint-disable-next-line @next/next/no-img-element -- presigned, short-lived URL */}
      <img
        alt={alt}
        className="max-h-[65vh] w-auto max-w-full object-contain"
        referrerPolicy="no-referrer"
        src={src}
        onError={() => setLoaded(true)}
        onLoad={() => setLoaded(true)}
      />
    </div>
  );
}
