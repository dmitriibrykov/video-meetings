import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { AppHeader } from '@/components/app-header';
import { Dashboard, DashboardSkeleton } from './_home/dashboard';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home.metadata');
  return { title: t('title') };
}

/**
 * Home page, for signed-in users only: `Dashboard` redirects to sign-in without a valid session.
 * The header is the static shell; everything that depends on the user streams in under Suspense.
 */
export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-4 py-8 sm:py-12">
        <Suspense fallback={<DashboardSkeleton />}>
          <Dashboard />
        </Suspense>
      </main>
    </div>
  );
}
