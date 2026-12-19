'use client';

import { Alert, Spinner } from '@heroui/react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import type { FilesErrorCode } from './schema';

type PlaybackError = Extract<FilesErrorCode, 'notFound' | 'serverUnavailable' | 'unexpected'>;

/**
 * Asks the playback Route Handler for a fresh URL. On an expired session the handler redirects to
 * sign-in, and so does the page, as everywhere else in the app.
 */
async function fetchPlaybackUrl(href: string): Promise<{ url: string } | { error: PlaybackError }> {
  try {
    const response = await fetch(href, { cache: 'no-store' });
    if (response.redirected) {
      window.location.assign(response.url);
      return { error: 'unexpected' };
    }
    if (response.status === 404) return { error: 'notFound' };
    if (response.status === 503) return { error: 'serverUnavailable' };
    if (!response.ok) return { error: 'unexpected' };
    return { url: ((await response.json()) as { url: string }).url };
  } catch {
    return { error: 'serverUnavailable' };
  }
}

/**
 * A recording asks for a new URL at most once per this interval after a playback error: a URL
 * that expired mid-playback is replaced, but a file the browser cannot decode does not loop.
 */
const RECOVER_INTERVAL_MS = 30_000;

/**
 * The native `<video>` (with the poster frame) or `<audio>` player of a recording, mounted while
 * the viewer is open. It gets a presigned playback URL (through the playback Route Handler) when it
 * mounts; storage
 * answers the browser's Range requests on that URL, so seeking works without downloading the
 * whole file. When the URL expires mid-playback the player gets a new one and resumes where it
 * was. Native controls are keyboard-operable and labelled by `aria-label`.
 */
export function MediaPlayer({
  meetingId,
  fileId,
  name,
  mimeType,
  posterUrl,
}: {
  meetingId: string;
  fileId: string;
  name: string;
  mimeType: string;
  posterUrl: string | null;
}) {
  const locale = useLocale();
  const t = useTranslations('meeting.files.player');
  const tErrors = useTranslations('meeting.files.errors');
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<PlaybackError | 'playbackFailed' | null>(null);
  const playbackHref = `/${locale}/meetings/${meetingId}/files/${fileId}/playback`;
  /** Where to continue after a new URL was loaded, and whether it was playing. */
  const resume = useRef<{ time: number; playing: boolean } | null>(null);
  const lastRecovery = useRef(-Infinity);
  /**
   * The position and play state as last seen while the media worked. A failed load may already
   * have reset the element (`currentTime` back to 0, `paused`) by the time `error` fires.
   */
  const position = useRef({ time: 0, playing: false });

  useEffect(() => {
    let active = true;
    void fetchPlaybackUrl(playbackHref).then((result) => {
      if (!active) return;
      if ('url' in result) setUrl(result.url);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [playbackHref]);

  const onError = () => {
    const now = performance.now();
    if (now - lastRecovery.current < RECOVER_INTERVAL_MS) {
      setError('playbackFailed');
      return;
    }
    // Most likely the URL expired (storage answers 403): get a new one and continue.
    lastRecovery.current = now;
    resume.current = { ...position.current };
    void fetchPlaybackUrl(playbackHref).then((result) => {
      if ('url' in result) setUrl(result.url);
      else setError(result.error);
    });
  };

  const onLoadedMetadata = (event: SyntheticEvent<HTMLMediaElement>) => {
    const media = event.currentTarget;
    const position = resume.current;
    resume.current = null;
    if (!position) return;
    media.currentTime = position.time;
    // Autoplay rules may refuse it; the user then presses play again.
    if (position.playing) media.play().catch(() => {});
  };

  if (error) {
    return (
      <Alert role="alert" status="danger">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{t('errorTitle')}</Alert.Title>
          <Alert.Description>
            {error === 'playbackFailed'
              ? t('playbackFailed')
              : tErrors(error, { kind: 'recording' })}
          </Alert.Description>
        </Alert.Content>
      </Alert>
    );
  }

  if (!url) {
    return (
      <div className="flex aspect-video items-center justify-center rounded-2xl bg-surface-secondary">
        <Spinner aria-label={t('loading')} />
      </div>
    );
  }

  const common = {
    'aria-label': t('label', { name }),
    controls: true,
    onError,
    onLoadedMetadata,
    // Not while a new URL loads: its `timeupdate` at 0 would overwrite the position to resume.
    onTimeUpdate: (event: SyntheticEvent<HTMLMediaElement>) => {
      if (!resume.current) position.current.time = event.currentTarget.currentTime;
    },
    // The target of a seek, before any frame there has played: the seek's own Range request may
    // be the one that fails.
    onSeeking: (event: SyntheticEvent<HTMLMediaElement>) => {
      if (!resume.current) position.current.time = event.currentTarget.currentTime;
    },
    onPlay: () => {
      position.current.playing = true;
    },
    onPause: () => {
      if (!resume.current) position.current.playing = false;
    },
    // Only the headers and the index until the user presses play; seeking then uses Range.
    preload: 'metadata' as const,
    src: url,
  };

  return mimeType.startsWith('video/') ? (
    <video
      {...common}
      className="aspect-video w-full rounded-2xl bg-black"
      playsInline
      poster={posterUrl ?? undefined}
    />
  ) : (
    <audio {...common} className="w-full" />
  );
}
