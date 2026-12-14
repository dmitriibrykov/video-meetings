import { defineRouting } from 'next-intl/routing';

const routing = defineRouting({
  locales: ['en', 'ru'],
  defaultLocale: 'en',
  localePrefix: 'always',
});

export default routing;
