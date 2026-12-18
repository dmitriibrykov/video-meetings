import { Video } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { LogoutButton } from './logout-button';

/** Header of the signed-in pages: the app name (a link to the dashboard) and the logout button. */
export function AppHeader() {
  const t = useTranslations('metadata');

  return (
    <header className="border-b border-border">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3">
        <Link
          className="flex items-center gap-2 rounded-lg font-semibold outline-none focus-visible:ring-2 focus-visible:ring-focus"
          href="/"
        >
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-foreground">
            <Video aria-hidden className="size-4" />
          </span>
          {t('title')}
        </Link>
        <LogoutButton />
      </div>
    </header>
  );
}
