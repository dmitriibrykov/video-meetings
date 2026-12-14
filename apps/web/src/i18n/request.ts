import { hasLocale } from 'next-intl';
import { getRequestConfig } from 'next-intl/server';
import { lang } from 'next/root-params';
import routing from './routing';

export default getRequestConfig(async () => {
  const paramsLang = await lang();
  const locale = hasLocale(routing.locales, paramsLang) ? paramsLang : routing.defaultLocale;

  return {
    locale,
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
