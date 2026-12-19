'use client';

import { useEffect } from 'react';
import { useRouter } from '@/i18n/navigation';

/** First wait between refreshes; each later one is longer, up to `MAX_DELAY_MS`. */
const FIRST_DELAY_MS = 3_000;
const MAX_DELAY_MS = 15_000;
/**
 * The api's worker gives a file 3 attempts of at most 60 s each, and a crashed attempt waits
 * for its 2-minute lease, so every preview ends well within this. Then the user reloads.
 */
const GIVE_UP_AFTER_MS = 10 * 60_000;

/**
 * Re-renders the files list while some preview is `pending`, so a thumbnail appears without a
 * reload once the api's background worker has rendered it. Renders nothing. Pauses while the tab
 * is hidden. Each `router.refresh()` fetches the server components again; client state (an open
 * dialog, an upload in progress) survives it, and the images already shown come from the browser
 * cache (their URLs stay the same for a while).
 *
 * `pendingIds` is the sorted, joined ids of the pending files: a new pending file (another upload)
 * starts a new round with its own time limit, even when an older one was still pending.
 */
export function PendingPreviewsRefresh({ pendingIds }: { pendingIds: string }) {
  const router = useRouter();

  useEffect(() => {
    if (!pendingIds) return;
    const startedAt = performance.now();
    let delay = FIRST_DELAY_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const expired = () => performance.now() - startedAt > GIVE_UP_AFTER_MS;
    const schedule = () => {
      timer = setTimeout(tick, delay);
      delay = Math.min(delay * 1.5, MAX_DELAY_MS);
    };
    const tick = () => {
      timer = undefined;
      if (expired()) return;
      // A hidden tab waits for `visibilitychange` instead of refreshing in the background.
      if (document.hidden) return;
      router.refresh();
      schedule();
    };
    const onVisible = () => {
      if (!document.hidden && timer === undefined) tick();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pendingIds, router]);

  return null;
}
