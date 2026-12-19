'use client';

import { Alert, Button, Label, ProgressBar } from '@heroui/react';
import { CloudUpload, Upload, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { DropZone, FileTrigger, isFileDropItem, Text, type DropItem } from 'react-aria-components';
import type { PresignedUpload } from '@/lib/meeting-files';
import { completeUpload, startUpload } from './actions';
import { useFilesAnnouncer } from './files-announcer';
import { ACCEPTED_EXTENSIONS, checkFile, mimeTypeOf, type FileKind } from './file-kinds';
import type { FilesErrorCode } from './schema';

type UploadState =
  | { phase: 'idle' }
  | { phase: 'uploading'; name: string; percent: number }
  | { phase: 'finishing'; name: string }
  | { phase: 'done'; name: string }
  // `name` is missing when the drop or paste had no single file to name.
  | { phase: 'error'; name?: string; code: FilesErrorCode; kind?: FileKind };

type SendResult = 'ok' | 'aborted' | 'failed';

/**
 * Upload control of the files panel: a drop zone (drag and drop, or paste into its keyboard
 * focusable drop target) around a file picker button, then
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
  const { announce } = useFilesAnnouncer();
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  // Id of the running upload. Cancel (or leaving the page) bumps it, so an upload whose
  // `startUpload` is still pending stops there instead of sending its bytes, even if a new upload
  // has started meanwhile.
  const uploadIdRef = useRef(0);
  const alertRef = useRef<HTMLDivElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const progressLabelId = useId();

  // Leaving the page cancels a running upload; the api sweeps the pending record later.
  useEffect(
    () => () => {
      uploadIdRef.current += 1;
      xhrRef.current?.abort();
    },
    [],
  );

  const cancel = (name: string) => {
    uploadIdRef.current += 1;
    // The XHR's `abort` event finishes the upload as canceled; before it exists, do it here.
    if (xhrRef.current) {
      xhrRef.current.abort();
    } else {
      setState({ phase: 'idle' });
      announce(t('canceled', { name }));
    }
  };

  // A drop while an upload runs is refused with a note, shown until that upload ends.
  const [refusedDuring, setRefusedDuring] = useState<string | null>(null);

  // A file dropped just outside the drop zone would make the browser open it in this tab, and the
  // page, with any running upload, would be gone.
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  useEffect(() => {
    if (state.phase === 'error') alertRef.current?.focus();
  }, [state]);

  const busy = state.phase === 'uploading' || state.phase === 'finishing';

  /**
   * Cancel leaves the page when the upload moves on to saving, and the whole progress block when
   * it ends. If it had focus, focus would fall to `<body>`: keep it in the control instead, on
   * the progress block while saving (the picker is disabled then), on the picker afterwards.
   * React dispatches no `blur` for a node it removes, so `focusInProgress` stays set exactly
   * when focus was lost that way; a real blur clears it.
   */
  const focusInProgress = useRef(false);
  useEffect(() => {
    if (!focusInProgress.current) return;
    if (document.activeElement && document.activeElement !== document.body) {
      focusInProgress.current = false; // e.g. an error focused its alert
      return;
    }
    const picker = chooseRef.current;
    if (picker && !picker.disabled) {
      focusInProgress.current = false;
      picker.focus();
    } else {
      progressRef.current?.focus();
    }
  }, [state.phase]);

  const upload = async (file: File, fail: (code: FilesErrorCode, kind?: FileKind) => void) => {
    // The api checks all of it again, and the real content too; this only saves a round trip
    // (and, for a 2 GB recording, the whole upload).
    const check = checkFile(file);
    if (!check.ok) return fail(check.code, 'kind' in check ? check.kind : undefined);
    // From here on `fileTooLarge` can only be about the kind the extension names.
    const failWithKind = (code: FilesErrorCode) => fail(code, check.kind);

    uploadIdRef.current += 1;
    const id = uploadIdRef.current;
    setState({ phase: 'uploading', name: file.name, percent: 0 });
    announce(t('started', { name: file.name }));

    const started = await startUpload(locale, meetingId, {
      name: file.name,
      size: file.size,
      mimeType: mimeTypeOf(file),
    });
    // Canceled while `startUpload` ran: `cancel` has already reset the control.
    if (id !== uploadIdRef.current) return;
    if ('error' in started) return failWithKind(started.error);

    let lastMilestone = 0;
    const result = await sendToStorage(started.upload, file, xhrRef, (percent) => {
      setState({ phase: 'uploading', name: file.name, percent });
      // Screen readers hear every 25 %, not every progress event.
      const milestone = Math.floor(percent / 25) * 25;
      if (milestone > lastMilestone && milestone < 100) {
        lastMilestone = milestone;
        announce(t('progress', { name: file.name, percent: milestone }));
      }
    });
    if (result === 'aborted') {
      setState({ phase: 'idle' });
      announce(t('canceled', { name: file.name }));
      return;
    }
    if (result === 'failed') return failWithKind('uploadFailed');

    setState({ phase: 'finishing', name: file.name });
    const completed = await completeUpload(locale, meetingId, started.fileId);
    if ('error' in completed) return failWithKind(completed.error);

    setState({ phase: 'done', name: file.name });
    announce(t('done', { name: file.name }));
  };

  const start = (file: File) => {
    const fail = (code: FilesErrorCode, kind?: FileKind) => {
      setState({ phase: 'error', name: file.name, code, kind });
    };
    // A Server Action call rejects when the web server cannot be reached.
    upload(file, fail).catch(() => fail('serverUnavailable'));
  };

  // Dropped or pasted: the panel uploads one file at a time, and only files.
  const handleDrop = async (items: DropItem[]) => {
    // Refused rather than disabling the zone: a disabled zone lets the browser handle the drop.
    if (busy) {
      setRefusedDuring(state.name);
      announce(t('waitForUpload'));
      return;
    }
    const files = items.filter(isFileDropItem);
    if (files.length !== 1 || items.length !== files.length) {
      setState({ phase: 'error', code: files.length > 1 ? 'multipleFiles' : 'notAFile' });
      return;
    }
    const file = await files[0].getFile().catch(() => null);
    if (file) start(file);
    else setState({ phase: 'error', code: 'notAFile' });
  };

  return (
    <div className="flex flex-col gap-3">
      <DropZone
        // Without it the hidden drop target is named with React Aria's untranslated "DropZone".
        aria-label={t('dropTarget')}
        // Its visually hidden drop target is the paste target for keyboard users, so the focus
        // ring goes around the whole zone.
        className={({ isDropTarget, isFocusVisible }) =>
          [
            'file-drop-zone flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors',
            isDropTarget ? 'border-accent bg-accent-soft' : 'border-border',
            isFocusVisible ? 'ring-2 ring-focus ring-offset-2 ring-offset-background' : '',
          ].join(' ')
        }
        onDrop={(event) => void handleDrop(event.items)}
      >
        <CloudUpload aria-hidden className="size-8 text-muted" />
        {/* Names the hidden drop target too (`slot="label"`). */}
        {/* Hidden on touch screens, which can neither drag files in nor paste into the zone. */}
        <Text className="font-medium pointer-coarse:sr-only" slot="label">
          {t('dropHere')}
        </Text>
        <FileTrigger
          acceptedFileTypes={ACCEPTED_EXTENSIONS}
          onSelect={(files) => {
            const file = files?.[0];
            if (file) start(file);
          }}
        >
          <Button ref={chooseRef} className="max-md:h-11" isDisabled={busy}>
            <Upload aria-hidden className="size-4" />
            {t('choose')}
          </Button>
        </FileTrigger>
        <p className="text-sm text-muted">{t('hint')}</p>
        {busy && refusedDuring === state.name ? (
          <p className="text-sm font-medium">{t('waitForUpload')}</p>
        ) : null}
      </DropZone>

      {state.phase === 'uploading' || state.phase === 'finishing' ? (
        <div
          ref={progressRef}
          aria-labelledby={progressLabelId}
          className="flex items-end gap-3 rounded-2xl border border-border p-4 outline-none"
          // Named, because focus moves here while saving (see `focusInProgress`).
          role="group"
          tabIndex={-1}
          onBlur={() => (focusInProgress.current = false)}
          onFocus={() => (focusInProgress.current = true)}
        >
          <ProgressBar
            className="min-w-0 flex-1"
            isIndeterminate={state.phase === 'finishing'}
            value={state.phase === 'uploading' ? state.percent : undefined}
          >
            <Label className="[overflow-wrap:anywhere]" id={progressLabelId}>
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
              onPress={() => cancel(state.name)}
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
            <Alert.Title className="[overflow-wrap:anywhere]">
              {state.name ? t('errorTitle', { name: state.name }) : t('errorTitleNoName')}
            </Alert.Title>
            <Alert.Description>
              {tErrors(state.code, { kind: state.kind ?? 'other' })}
            </Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}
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
