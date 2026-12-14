import { cookies } from 'next/headers';

/** httpOnly cookie that holds the api access token (JWT). */
export const SESSION_COOKIE = 'access_token';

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

/** Reads `exp` from the JWT payload so the cookie expires together with the token. */
function tokenExpiry(token: string): Date | undefined {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: unknown };
    return typeof payload.exp === 'number' ? new Date(payload.exp * 1000) : undefined;
  } catch {
    return undefined;
  }
}
