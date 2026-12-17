import 'server-only';

import { cache } from 'react';
import { z } from 'zod';
import { apiFetch } from './dal';

/** A meeting as the api returns it (`apps/api/src/meetings`); dates are ISO 8601 strings. */
export interface Meeting {
  id: string;
  title: string;
  date: string;
  participants: string[];
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

const uuid = z.uuid();

/**
 * `GET /meetings`: the meetings the user owns or is invited to. Redirects to sign-in without a
 * valid session (see `apiFetch`); `null` means the api is unavailable or failed.
 */
export async function getMeetings(): Promise<Meeting[] | null> {
  const response = await apiFetch('/meetings');
  if (!response?.ok) return null;
  return (await response.json()) as Meeting[];
}

export type MeetingResult =
  | { status: 'ok'; meeting: Meeting }
  /** Missing, not visible to the user (the api answers 404 to both) or a malformed id. */
  | { status: 'notFound' }
  /** The api is unreachable or failed. */
  | { status: 'error' };

/**
 * `GET /meetings/:id`. A malformed id never reaches the api. Redirects to sign-in without a
 * valid session. Memoized per request, so the page and its sections can share one call.
 */
export const getMeeting = cache(async (id: string): Promise<MeetingResult> => {
  if (!uuid.safeParse(id).success) return { status: 'notFound' };

  const response = await apiFetch(`/meetings/${id}`);
  if (response?.status === 404) return { status: 'notFound' };
  if (!response?.ok) return { status: 'error' };
  return { status: 'ok', meeting: (await response.json()) as Meeting };
});
