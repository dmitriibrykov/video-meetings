import 'server-only';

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

/**
 * `GET /meetings`: the meetings the user owns or is invited to. Redirects to sign-in without a
 * valid session (see `apiFetch`); `null` means the api is unavailable or failed.
 */
export async function getMeetings(): Promise<Meeting[] | null> {
  const response = await apiFetch('/meetings');
  if (!response?.ok) return null;
  return (await response.json()) as Meeting[];
}
