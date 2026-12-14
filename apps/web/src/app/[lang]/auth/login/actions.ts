'use server';

import { hasLocale } from 'next-intl';
import { z } from 'zod';
import { redirect } from '@/i18n/navigation';
import routing from '@/i18n/routing';
import { API_URL } from '@/lib/api';
import { setSession } from '@/lib/session';
import { loginSchema, type LoginState } from './schema';

/**
 * `locale` is bound on the client (`login.bind(null, locale)`), but Server Action arguments
 * arrive over the network and can be forged, so it is typed `unknown` and validated here.
 */
export async function login(
  locale: unknown,
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  if (!hasLocale(routing.locales, locale)) {
    return { error: 'corruptedRequest' };
  }

  const parsed = loginSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!parsed.success) {
    // The schema's messages are `LoginErrorCode`s, so the flattened messages are too.
    return {
      fieldErrors: z.flattenError(parsed.error).fieldErrors as LoginState['fieldErrors'],
    };
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
      cache: 'no-store',
    });
  } catch {
    return { error: 'serverUnavailable' };
  }

  // The api answers 401 for both an unknown email and a wrong password, on purpose.
  if (response.status === 401) {
    return { error: 'invalidCredentials' };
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
