import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { AppHeader } from '@/components/app-header';
import { Link } from '@/i18n/navigation';
import { MeetingDetails, MeetingDetailsSkeleton } from './_meeting/meeting-details';

// Static on purpose: a title from the api would make the metadata wait for it (Cache Components).
export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meeting.metadata');
  return { title: t('title') };
}

/**
 * A meeting page, for the owner and the invited participants. The header and the back link are
 * the static shell; the meeting streams in under Suspense and 404s when the api does not show it.
 */
export default function MeetingPage({ params }: PageProps<'/[lang]/meetings/[id]'>) {
  const t = useTranslations('meeting');

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:py-12">
        <Link
          className="inline-flex min-h-11 items-center gap-1.5 self-start rounded-lg text-sm font-medium text-muted outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus"
          href="/"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {t('back')}
        </Link>

        <Suspense fallback={<MeetingDetailsSkeleton />}>
          <MeetingDetails id={params.then((p) => p.id)} />
        </Suspense>
      </main>
    </div>
  );
}
