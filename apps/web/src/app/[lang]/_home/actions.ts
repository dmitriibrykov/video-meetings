'use server';

import { hasLocale } from 'next-intl';
import { refresh } from 'next/cache';
import { z } from 'zod';
import { redirect } from '@/i18n/navigation';
import routing from '@/i18n/routing';
import { apiFetch, verifySession } from '@/lib/dal';
import type { Meeting } from '@/lib/meetings';
import { clearSession } from '@/lib/session';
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

  // Before validation: with an expired session, go to sign-in rather than show field errors.
  await verifySession(locale);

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

  // Redirects to sign-in if the api rejects the token.
  const response = await apiFetch(
    '/meetings',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
    },
    locale,
  );
  if (!response) {
    return { error: 'serverUnavailable' };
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
