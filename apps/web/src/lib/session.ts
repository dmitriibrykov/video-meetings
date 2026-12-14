import { cookies } from 'next/headers';

/** httpOnly cookie that holds the api access token (JWT). */
export const SESSION_COOKIE = 'access_token';

export interface Session {
  /** The raw access token, sent to the api as `Authorization: Bearer <token>`. */
  token: string;
  email: string;
}

/** Stores the access token; call it from a Server Action or a Route Handler. */
export async function setSession(accessToken: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, accessToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: tokenExpiry(accessToken),
  });
}

/** Removes the access token; call it from a Server Action or a Route Handler. */
export async function clearSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

/**
 * Reads the session from the cookie. The token is only decoded, not verified: the web app does
 * not know the signing secret. Treat the result as trusted only after the api has accepted the
 * token (any authenticated request answers 401 for a forged or expired one).
 */
export async function getSession(): Promise<Session | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const payload = decodePayload(token);
  if (typeof payload?.email !== 'string') return null;

  // No expiry check here: the cookie expires together with the token, and the api rejects an
  // expired one anyway. (`Date.now()` would also break prerendering under Cache Components.)
  return { token, email: payload.email };
}

/** Reads `exp` from the JWT payload so the cookie expires together with the token. */
function tokenExpiry(token: string): Date | undefined {
  const exp = decodePayload(token)?.exp;
  return typeof exp === 'number' ? new Date(exp * 1000) : undefined;
}

function decodePayload(token: string): Record<string, unknown> | null {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    );
    return typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
