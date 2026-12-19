'use client';

import { Alert, AlertDialog, Button, useOverlayState } from '@heroui/react';
import { Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { deleteFile } from './actions';
import { useFilesAnnouncer } from './files-announcer';
import type { FilesErrorCode } from './schema';

/**
 * Delete control of a file row, rendered only when the api says the user may delete the file
 * (`canDelete`: the uploader or the meeting owner). A confirmation dialog, then `deleteFile`.
 * On success the row leaves the page, so the result is announced and focus moves to the panel
 * heading. A file that is already gone counts as deleted.
 *
 * The dialog stays open (pending) until the refreshed list removes the row, and focus moves when
 * this component unmounts: closing the dialog first would restore focus to the trigger at the end
 * of its exit animation, by which time the trigger is gone and focus is lost to `<body>`.
 */
export function DeleteFileButton({
  meetingId,
  fileId,
  name,
}: {
  meetingId: string;
  fileId: string;
  name: string;
}) {
  const locale = useLocale();
  const t = useTranslations('meeting.files.delete');
  const tErrors = useTranslations('meeting.files.errors');
  const { announce, focusPanel } = useFilesAnnouncer();
  const dialog = useOverlayState();
  const [error, setError] = useState<FilesErrorCode | null>(null);
  const [isPending, startTransition] = useTransition();
  const deleted = useRef(false);

  useEffect(
    () => () => {
      if (deleted.current) focusPanel();
    },
    [focusPanel],
  );

  // The list was refreshed but still has this row (e.g. a stale render): close the dialog.
  useEffect(() => {
    if (!isPending && deleted.current) {
      deleted.current = false;
      dialog.close();
    }
  }, [isPending, dialog]);

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result = await deleteFile(locale, meetingId, fileId).catch(() => ({
        error: 'serverUnavailable' as const,
      }));
      if ('ok' in result || result.error === 'notFound') {
        deleted.current = true;
        announce(t('ok' in result ? 'done' : 'alreadyDeleted', { name }));
        return;
      }
      setError(result.error);
    });
  };

  return (
    <AlertDialog
      isOpen={dialog.isOpen}
      onOpenChange={(open) => {
        if (isPending) return;
        if (open) setError(null);
        dialog.setOpen(open);
      }}
    >
      <Button
        isIconOnly
        aria-label={t('trigger', { name })}
        className="shrink-0 max-md:size-11"
        variant="tertiary"
      >
        <Trash2 aria-hidden className="size-4" />
      </Button>
      {/* Escape cancels, as in any dialog; HeroUI turns that off for alert dialogs by default. */}
      <AlertDialog.Backdrop isKeyboardDismissDisabled={isPending}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[420px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading className="[overflow-wrap:anywhere]">
                {t('title', { name })}
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="flex flex-col gap-3">
              <p>{t('description')}</p>
              {error ? (
                <Alert role="alert" status="danger">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Title>{t('errorTitle')}</Alert.Title>
                    <Alert.Description>{tErrors(error, { kind: 'other' })}</Alert.Description>
                  </Alert.Content>
                </Alert>
              ) : null}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button
                className="max-md:h-11"
                isDisabled={isPending}
                slot="close"
                variant="tertiary"
              >
                {t('cancel')}
              </Button>
              <Button
                className="max-md:h-11"
                isPending={isPending}
                variant="danger"
                onPress={confirm}
              >
                {t('confirm')}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}
