'use server';

import { hasLocale } from 'next-intl';
import { refresh } from 'next/cache';
import { z } from 'zod';
import { redirect } from '@/i18n/navigation';
import routing from '@/i18n/routing';
import { API_URL } from '@/lib/api';
import type { Meeting } from '@/lib/meetings';
import { clearSession, getSession } from '@/lib/session';
import { createMeetingSchema, type CreateMeetingState } from './schema';

/** `locale` is bound on the client; it arrives over the network, so it is validated here. */
export async function logout(locale: unknown): Promise<void> {
  await clearSession();
  redirect({
    href: '/auth/login',
    locale: hasLocale(routing.locales, locale) ? locale : routing.defaultLocale,
  });
}

export async function createMeeting(
  locale: unknown,
  _prev: CreateMeetingState,
  formData: FormData,
): Promise<CreateMeetingState> {
  if (!hasLocale(routing.locales, locale)) {
    return { error: 'corruptedRequest' };
  }

  const session = await getSession();
  if (!session) {
    return redirect({ href: '/auth/login', locale });
  }

  const parsed = createMeetingSchema.safeParse({
    title: formData.get('title'),
    date: formData.get('date'),
    participants: formData.get('participants') ?? '',
  });
  if (!parsed.success) {
    // The schema's messages are `CreateMeetingErrorCode`s, so the flattened messages are too.
    return {
      fieldErrors: z.flattenError(parsed.error).fieldErrors as CreateMeetingState['fieldErrors'],
    };
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}/meetings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify(parsed.data),
      cache: 'no-store',
    });
  } catch {
    return { error: 'serverUnavailable' };
  }

  if (response.status === 401) {
    await clearSession();
    return redirect({ href: '/auth/login', locale });
  }
  if (response.status === 400) {
    return { error: 'invalidInput' };
  }
  if (!response.ok) {
    return { error: 'unexpected' };
  }

  const meeting = (await response.json()) as Meeting;
  // Re-render the dashboard so the count and the latest meetings include the new one.
  refresh();
  return { createdId: meeting.id };
}
