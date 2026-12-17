import { Alert, Card, Skeleton } from '@heroui/react';
import { CalendarDays, Users } from 'lucide-react';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { getMeeting } from '@/lib/meetings';
import { FilesPanel, FilesPanelSkeleton } from '../_files/files-panel';

/**
 * The meeting's title, date, files panel and participants. Calls the api on every request, so it renders
 * inside `<Suspense>`. A missing, foreign or malformed id ends in the 404 page; without a valid
 * session `apiFetch` redirects to sign-in.
 */
export async function MeetingDetails({ id }: { id: Promise<string> }) {
  const result = await getMeeting(await id);
  if (result.status === 'notFound') notFound();

  const t = await getTranslations('meeting');

  if (result.status === 'error') {
    return (
      <Alert role="alert" status="danger">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{t('loadError.title')}</Alert.Title>
          <Alert.Description>{t('loadError.description')}</Alert.Description>
        </Alert.Content>
      </Alert>
    );
  }

  const { meeting } = result;
  const format = await getFormatter();

  return (
    <>
      <section className="flex min-w-0 flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight break-words">{meeting.title}</h1>
        <p className="inline-flex items-center gap-1.5 text-muted">
          <CalendarDays aria-hidden className="size-4 shrink-0" />
          <time dateTime={meeting.date}>
            {format.dateTime(new Date(meeting.date), { dateStyle: 'full', timeStyle: 'short' })}
          </time>
        </p>
      </section>

      <div className="grid items-start gap-4 md:grid-cols-3">
        {/* Loaded only once the meeting is known to be visible, so a 404 never flashes it. */}
        <div className="min-w-0 md:col-span-2">
          <Suspense fallback={<FilesPanelSkeleton />}>
            <FilesPanel meetingId={meeting.id} />
          </Suspense>
        </div>

        <Card className="min-w-0 p-6">
          <Card.Header>
            <h2 className="flex items-center gap-2 text-lg font-semibold">
              <Users aria-hidden className="size-5 text-muted" />
              {t('participants.title')}
            </h2>
            <Card.Description>
              {t('participants.description', { count: meeting.participants.length })}
            </Card.Description>
          </Card.Header>
          {meeting.participants.length > 0 ? (
            <Card.Content>
              <ul className="flex flex-wrap gap-2">
                {meeting.participants.map((email) => (
                  <li
                    key={email}
                    className="max-w-full truncate rounded-full bg-default px-3 py-1 text-sm"
                    title={email}
                  >
                    {email}
                  </li>
                ))}
              </ul>
            </Card.Content>
          ) : null}
        </Card>
      </div>
    </>
  );
}

/** Same layout as `MeetingDetails`, shown while the meeting loads. */
export function MeetingDetailsSkeleton() {
  return (
    <>
      <div className="flex flex-col gap-2">
        <Skeleton className="h-9 w-80 max-w-full rounded-lg" />
        <Skeleton className="h-5 w-64 max-w-full rounded-lg" />
      </div>
      <div className="grid items-start gap-4 md:grid-cols-3">
        <div className="md:col-span-2">
          <FilesPanelSkeleton />
        </div>
        <Skeleton className="h-36 rounded-3xl" />
      </div>
    </>
  );
}
