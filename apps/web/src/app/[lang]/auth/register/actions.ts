'use server';

import { z } from 'zod';
import { API_URL } from '@/lib/api';
import { setSession } from '@/lib/session';
import { registerSchema, type RegisterState } from './schema';
import { redirect } from '@/i18n/navigation';
import { hasLocale } from 'next-intl';
import routing from '@/i18n/routing';

/**
 * `locale` is bound on the client (`register.bind(null, locale)`), but Server Action arguments
 * arrive over the network and can be forged, so it is typed `unknown` and validated here.
 */
export async function register(
  locale: unknown,
  _prev: RegisterState,
  formData: FormData,
): Promise<RegisterState> {
  if (!hasLocale(routing.locales, locale)) {
    return { error: 'corruptedRequest' };
  }

  const parsed = registerSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!parsed.success) {
    // The schema's messages are `RegisterErrorCode`s, so the flattened messages are too.
    return {
      fieldErrors: z.flattenError(parsed.error).fieldErrors as RegisterState['fieldErrors'],
    };
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
      cache: 'no-store',
    });
  } catch {
    return { error: 'serverUnavailable' };
  }

  if (response.status === 409) {
    return { fieldErrors: { email: ['emailTaken'] } };
  }
  if (response.status === 400) {
    return { error: 'invalidInput' };
  }
  if (!response.ok) {
    return { error: 'unexpected' };
  }

  const { accessToken } = (await response.json()) as { accessToken: string };
  await setSession(accessToken);

  return redirect({ href: '/', locale });
}
