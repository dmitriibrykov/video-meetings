import { Video } from 'lucide-react';
import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { Dashboard, DashboardSkeleton } from './_home/dashboard';
import { LogoutButton } from './_home/logout-button';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.metadata');
  return { title: t('title') };
}

/**
 * Home page, for signed-in users only: `Dashboard` redirects to sign-in without a valid session.
 * The header is the static shell; everything that depends on the user streams in under Suspense.
 */
export default function HomePage() {
  const t = useTranslations('metadata');

  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-2 font-semibold">
            <div className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-foreground">
              <Video aria-hidden className="size-4" />
            </div>
            {t('title')}
          </div>
          <LogoutButton />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:py-12">
        <Suspense fallback={<DashboardSkeleton />}>
          <Dashboard />
        </Suspense>
      </main>
    </div>
  );
}
