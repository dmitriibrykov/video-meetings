'use client';

import { Alert, Button, Label, ProgressBar } from '@heroui/react';
import { Upload, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { PresignedUpload } from '@/lib/meeting-files';
import { completeUpload, startUpload } from './actions';
import { FALLBACK_MIME_TYPE, MAX_FILE_SIZE, type FilesErrorCode } from './schema';

type UploadState =
  | { phase: 'idle' }
  | { phase: 'uploading'; name: string; percent: number }
  | { phase: 'finishing'; name: string }
  | { phase: 'done'; name: string }
  | { phase: 'error'; code: FilesErrorCode };

type SendResult = 'ok' | 'aborted' | 'failed';

/**
 * Upload control of the files panel: a file picker, then
 * 1. `startUpload` (Server Action) creates the file and returns a presigned POST;
 * 2. the browser sends the file straight to storage with XHR (`fetch` has no upload progress),
 *    so a 2 GB recording never passes through Next;
 * 3. `completeUpload` (Server Action) confirms it and refreshes the list.
 */
export function FileUpload({ meetingId }: { meetingId: string }) {
  const locale = useLocale();
  const t = useTranslations('meeting.files.upload');
  const tErrors = useTranslations('meeting.files.errors');
  const [state, setState] = useState<UploadState>({ phase: 'idle' });
  const [announcement, setAnnouncement] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  // Set by cancel (or leaving the page) before the XHR exists, i.e. while `startUpload` runs.
  const canceledRef = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);

  const cancel = () => {
    canceledRef.current = true;
    xhrRef.current?.abort();
  };

  // Leaving the page cancels a running upload; the api sweeps the pending record later.
  useEffect(() => cancel, []);

  useEffect(() => {
    if (state.phase === 'error') alertRef.current?.focus();
  }, [state]);

  const busy = state.phase === 'uploading' || state.phase === 'finishing';

  const fail = (code: FilesErrorCode) => {
    setState({ phase: 'error', code });
    setAnnouncement('');
  };

  const upload = async (file: File) => {
    // Checked again on the server; this only saves a round trip.
    if (file.size === 0) return fail('fileEmpty');
    if (file.size > MAX_FILE_SIZE) return fail('fileTooLarge');

    canceledRef.current = false;
    setState({ phase: 'uploading', name: file.name, percent: 0 });
    setAnnouncement(t('started', { name: file.name }));

    const started = await startUpload(locale, meetingId, {
      name: file.name,
      size: file.size,
      mimeType: file.type.split(';')[0].trim() || FALLBACK_MIME_TYPE,
    });
    if ('error' in started) return fail(started.error);

    let lastMilestone = 0;
    // Canceled while `startUpload` ran: never start the XHR.
    const result = canceledRef.current
      ? 'aborted'
      : await sendToStorage(started.upload, file, xhrRef, (percent) => {
          setState({ phase: 'uploading', name: file.name, percent });
          // Screen readers hear every 25 %, not every progress event.
          const milestone = Math.floor(percent / 25) * 25;
          if (milestone > lastMilestone && milestone < 100) {
            lastMilestone = milestone;
            setAnnouncement(t('progress', { name: file.name, percent: milestone }));
          }
        });
    if (result === 'aborted') {
      setState({ phase: 'idle' });
      setAnnouncement(t('canceled', { name: file.name }));
      return;
    }
    if (result === 'failed') return fail('uploadFailed');

    setState({ phase: 'finishing', name: file.name });
    const completed = await completeUpload(locale, meetingId, started.fileId);
    if ('error' in completed) return fail(completed.error);

    setState({ phase: 'done', name: file.name });
    setAnnouncement(t('done', { name: file.name }));
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Clear the input so that choosing the same file again fires `change` again.
    event.target.value = '';
    // A Server Action call rejects when the web server cannot be reached.
    if (file) upload(file).catch(() => fail('serverUnavailable'));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {/* The native input stays in the DOM for the file dialog; the button opens it. */}
        <input
          ref={inputRef}
          aria-hidden
          className="hidden"
          tabIndex={-1}
          type="file"
          onChange={handleChange}
        />
        <Button className="max-md:h-11" isDisabled={busy} onPress={() => inputRef.current?.click()}>
          <Upload aria-hidden className="size-4" />
          {t('choose')}
        </Button>
        <p className="text-sm text-muted">{t('hint')}</p>
      </div>

      {state.phase === 'uploading' || state.phase === 'finishing' ? (
        <div className="flex items-end gap-3 rounded-2xl border border-border p-4">
          <ProgressBar
            className="min-w-0 flex-1"
            isIndeterminate={state.phase === 'finishing'}
            value={state.phase === 'uploading' ? state.percent : undefined}
          >
            <Label className="truncate">
              {state.phase === 'uploading'
                ? t('uploading', { name: state.name })
                : t('finishing', { name: state.name })}
            </Label>
            {state.phase === 'uploading' ? <ProgressBar.Output /> : null}
            <ProgressBar.Track>
              <ProgressBar.Fill />
            </ProgressBar.Track>
          </ProgressBar>
          {state.phase === 'uploading' ? (
            <Button
              isIconOnly
              aria-label={t('cancel', { name: state.name })}
              className="shrink-0 max-md:size-11"
              variant="tertiary"
              onPress={cancel}
            >
              <X aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div>
      ) : null}

      {state.phase === 'error' ? (
        <Alert ref={alertRef} className="outline-none" role="alert" status="danger" tabIndex={-1}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('errorTitle')}</Alert.Title>
            <Alert.Description>{tErrors(state.code)}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}

      {/* Progress milestones and the result, for screen readers. */}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

/**
 * POSTs the file to storage with the presigned form. The policy fields go first and the file
 * last: S3 ignores fields after the file. Progress updates are batched to one per frame, so a
 * large file does not re-render the panel on every progress event.
 */
function sendToStorage(
  upload: PresignedUpload,
  file: File,
  xhrRef: { current: XMLHttpRequest | null },
  onProgress: (percent: number) => void,
): Promise<SendResult> {
  return new Promise((resolve) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
    form.append('file', file);

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;
    let frame = 0;
    let percent = 0;

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      percent = Math.min(99, Math.floor((event.loaded / event.total) * 100));
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          onProgress(percent);
        });
      }
    };
    const finish = (result: SendResult) => {
      cancelAnimationFrame(frame);
      xhrRef.current = null;
      resolve(result);
    };
    xhr.onload = () => finish(xhr.status >= 200 && xhr.status < 300 ? 'ok' : 'failed');
    xhr.onerror = () => finish('failed');
    xhr.ontimeout = () => finish('failed');
    xhr.onabort = () => finish('aborted');

    xhr.open('POST', upload.url);
    xhr.send(form);
  });
}
