import 'server-only';

import type { Locale } from 'next-intl';
import { getLocale } from 'next-intl/server';
import { cache } from 'react';
import { redirect } from '@/i18n/navigation';
import { API_URL } from './api';
import { getSession, type Session } from './session';

/**
 * Data Access Layer: the single place that checks the session before data is read or changed.
 * `src/proxy.ts` already sends visitors without a session cookie to sign-in, but that check is
 * only optimistic (the cookie is not verified); every page, component and Server Action that
 * needs the user calls `verifySession()` or `apiFetch()` from here.
 *
 * `locale` is needed for the redirect. Server Components may omit it (it is read from the
 * request); Server Actions must pass it, because `getLocale()` fails there (see CLAUDE.md).
 */

/**
 * Returns the session or redirects to sign-in. Memoized per request, so several components can
 * call it during one render without reading the cookie again.
 *
 * The web app cannot check the JWT signature (it does not know the secret); the api does, on
 * every `apiFetch`. So read user data only through `apiFetch`, and render session fields (the
 * email) only together with data from it, as `Dashboard` does: a forged cookie then ends in a
 * redirect instead of a page.
 */
export const verifySession = cache(async (locale?: Locale): Promise<Session> => {
  const session = await getSession();
  if (!session) {
    return redirectToSignIn(locale);
  }
  return session;
});

/**
 * `fetch` to the api on behalf of the signed-in user: adds `Authorization: Bearer <token>`,
 * redirects to sign-in without a session or when the api rejects the token (401: forged,
 * revoked or signed with an old secret). Returns `null` when the api cannot be reached.
 */
export async function apiFetch(
  path: string,
  init: RequestInit = {},
  locale?: Locale,
): Promise<Response | null> {
  const session = await verifySession(locale);

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${session.token}`);

  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, { cache: 'no-store', ...init, headers });
  } catch {
    return null;
  }

  // Outside the try block: `redirect` throws, and that must not be mistaken for a network error.
  // The cookie is not cleared here (Server Components cannot change cookies); signing in again
  // overwrites it.
  if (response.status === 401) {
    return redirectToSignIn(locale);
  }
  return response;
}

async function redirectToSignIn(locale?: Locale): Promise<never> {
  return redirect({ href: '/auth/login', locale: locale ?? (await getLocale()) });
}
