import { API_URL } from './api';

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

export type MeetingsResult =
  { status: 'ok'; meetings: Meeting[] } | { status: 'unauthorized' } | { status: 'error' };

/** `GET /meetings`: the meetings the user owns or is invited to. */
export async function fetchMeetings(token: string): Promise<MeetingsResult> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
  } catch {
    return { status: 'error' };
  }

  if (response.status === 401) return { status: 'unauthorized' };
  if (!response.ok) return { status: 'error' };
  return { status: 'ok', meetings: (await response.json()) as Meeting[] };
}
