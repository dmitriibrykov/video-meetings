import { FileQuestion } from 'lucide-react';
import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('notFound.metadata');
  return { title: t('title') };
}

/**
 * Translated 404 page for every route under `[lang]`: unknown paths and `notFound()` calls, e.g.
 * a meeting that does not exist or that the user cannot see (the api does not tell them apart).
 */
export default function NotFound() {
  const t = useTranslations('notFound');

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-soft-foreground">
        <FileQuestion aria-hidden className="size-6" />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
      <p className="text-muted">{t('description')}</p>
      <Link
        className="inline-flex min-h-11 items-center rounded-full bg-accent px-5 font-medium text-accent-foreground outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2"
        href="/"
      >
        {t('home')}
      </Link>
    </main>
  );
}
