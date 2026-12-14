import { hasLocale } from 'next-intl';
import createMiddleware from 'next-intl/middleware';
import { NextResponse, type NextRequest } from 'next/server';
import routing from './i18n/routing';
import { SESSION_COOKIE } from './lib/session';

const intlMiddleware = createMiddleware(routing);

/** Pages open without a session (paths after the locale prefix). Every other page needs one. */
const PUBLIC_PATHS = ['/auth/login', '/auth/register'];

/**
 * 1. Optimistic auth check: a visitor without the session cookie is sent to sign-in before the
 *    page renders. The cookie is not verified here (Proxy runs on every request, prefetches
 *    included), so this is not the security boundary: the Data Access Layer
 *    (`src/lib/dal.ts`) verifies the session next to the data.
 * 2. next-intl: locale detection and redirects to the prefixed URL. Paths without a locale are
 *    left to it; the auth check runs on the redirected request.
 */
export default function proxy(request: NextRequest) {
  const [, locale, ...rest] = request.nextUrl.pathname.split('/');

  if (hasLocale(routing.locales, locale)) {
    const path = `/${rest.join('/')}`.replace(/\/+$/, '') || '/';
    const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

    if (!isPublic && !request.cookies.has(SESSION_COOKIE)) {
      return NextResponse.redirect(new URL(`/${locale}/auth/login`, request.url));
    }
  }

  return intlMiddleware(request);
}

export const config = {
  // Match all pathnames except for
  // - … if they start with `/api`, `/trpc`, `/_next` or `/_vercel`
  // - … the ones containing a dot (e.g. `favicon.ico`)
  matcher: '/((?!api|trpc|_next|_vercel|.*\\..*).*)',
};
