'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

interface FilesAnnouncer {
  /** Says `message` to screen readers through the panel's polite live region. */
  announce: (message: string) => void;
  /**
   * Moves focus to the panel heading. Used after a delete: the deleted row and its button leave
   * the page, and focus must not fall back to `<body>`.
   */
  focusPanel: () => void;
}

const FilesAnnouncerContext = createContext<FilesAnnouncer | null>(null);

/**
 * The files panel's live region and focus target, shared by the upload control and the
 * per-row delete buttons. It lives above the list, so an announcement survives the
 * re-render that removes a deleted row.
 */
export function FilesAnnouncerProvider({
  headingId,
  children,
}: {
  headingId: string;
  children: React.ReactNode;
}) {
  const [message, setMessage] = useState('');
  const regionRef = useRef<HTMLParagraphElement>(null);
  // The same text twice in a row is not a change, and screen readers would stay silent.
  const toggle = useRef(false);
  const waiting = useRef(0);

  const announce = useCallback((text: string) => {
    cancelAnimationFrame(waiting.current);
    let frames = 0;
    const say = () => {
      // While a modal dialog is open, React Aria makes everything outside it `inert`, this region
      // included, and screen readers ignore changes there. Wait until the dialog is gone (at
      // most about 2 s, then say it anyway).
      if (regionRef.current?.closest('[inert]') && frames++ < 120) {
        waiting.current = requestAnimationFrame(say);
        return;
      }
      toggle.current = !toggle.current;
      setMessage(toggle.current ? text : `${text}\u00a0`);
    };
    say();
  }, []);

  useEffect(() => () => cancelAnimationFrame(waiting.current), []);

  const focusPanel = useCallback(() => {
    // After React Aria's focus restore (scheduled for the next frame when a dialog unmounts),
    // which would aim at the removed button.
    requestAnimationFrame(() => document.getElementById(headingId)?.focus());
  }, [headingId]);

  const value = useMemo(() => ({ announce, focusPanel }), [announce, focusPanel]);

  return (
    <FilesAnnouncerContext value={value}>
      {children}
      <p ref={regionRef} aria-atomic="true" className="sr-only" role="status">
        {message}
      </p>
    </FilesAnnouncerContext>
  );
}

export function useFilesAnnouncer(): FilesAnnouncer {
  const value = useContext(FilesAnnouncerContext);
  if (!value) throw new Error('useFilesAnnouncer must be used inside FilesAnnouncerProvider');
  return value;
}
