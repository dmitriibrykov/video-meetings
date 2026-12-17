'use server';

import { hasLocale } from 'next-intl';
import { redirect } from '@/i18n/navigation';
import routing from '@/i18n/routing';
import { clearSession } from '@/lib/session';

/** `locale` is bound on the client; it arrives over the network, so it is validated here. */
export async function logout(locale: unknown): Promise<void> {
  await clearSession();
  redirect({
    href: '/auth/login',
    locale: hasLocale(routing.locales, locale) ? locale : routing.defaultLocale,
  });
}
