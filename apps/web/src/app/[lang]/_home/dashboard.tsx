import { Alert, Card, Skeleton } from '@heroui/react';
import { CalendarDays, Users } from 'lucide-react';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { redirect } from '@/i18n/navigation';
import { fetchMeetings, type Meeting } from '@/lib/meetings';
import { getSession } from '@/lib/session';
import { CreateMeeting } from './create-meeting';

const LATEST_COUNT = 3;

/**
 * The signed-in part of the home page. It reads the session cookie and calls the api on every
 * request, so it must render inside `<Suspense>` (Cache Components).
 */
export async function Dashboard() {
  const locale = await getLocale();
  const session = await getSession();
  if (!session) {
    return redirect({ href: '/auth/login', locale });
  }

  // The api verifies the token: a forged or revoked one answers 401 and goes back to sign-in.
  const result = await fetchMeetings(session.token);
  if (result.status === 'unauthorized') {
    return redirect({ href: '/auth/login', locale });
  }

  const t = await getTranslations('home');

  return (
    <>
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-3xl font-semibold tracking-tight break-words">
            {t('greeting', { email: session.email })}
          </h1>
          <p className="text-muted">{t('subtitle')}</p>
        </div>
        <CreateMeeting />
      </section>

      {result.status === 'ok' ? (
        <MeetingsOverview meetings={result.meetings} />
      ) : (
        <Alert role="alert" status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('loadError.title')}</Alert.Title>
            <Alert.Description>{t('loadError.description')}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
    </>
  );
}

async function MeetingsOverview({ meetings }: { meetings: Meeting[] }) {
  const t = await getTranslations('home');
  const format = await getFormatter();

  // "Latest" = most recently added, so a meeting the user has just created shows up here.
  const latest = meetings
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, LATEST_COUNT);

  return (
    <div className="grid gap-4 md:grid-cols-3">
      <Card className="min-w-0 p-6">
        <Card.Header>
          <Card.Title className="text-sm font-medium text-muted">{t('stats.title')}</Card.Title>
        </Card.Header>
        <Card.Content className="flex flex-col gap-1">
          <p className="text-5xl font-semibold tracking-tight tabular-nums">
            {format.number(meetings.length)}
          </p>
          <p className="text-sm text-muted">{t('stats.description', { count: meetings.length })}</p>
        </Card.Content>
      </Card>

      <Card className="min-w-0 p-6 md:col-span-2">
        <Card.Header>
          <Card.Title className="text-lg font-semibold">{t('latest.title')}</Card.Title>
          <Card.Description>{t('latest.description', { count: LATEST_COUNT })}</Card.Description>
        </Card.Header>
        <Card.Content>
          {latest.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-4 py-10 text-center">
              <CalendarDays aria-hidden className="size-8 text-muted" />
              <p className="font-medium">{t('latest.emptyTitle')}</p>
              <p className="text-sm text-muted">{t('latest.emptyDescription')}</p>
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {latest.map((meeting) => (
                <li key={meeting.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground">
                    <CalendarDays aria-hidden className="size-5" />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="truncate font-medium" title={meeting.title}>
                      {meeting.title}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted">
                      <time dateTime={meeting.date}>
                        {format.dateTime(new Date(meeting.date), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </time>
                      <span className="inline-flex items-center gap-1">
                        <Users aria-hidden className="size-3.5" />
                        {t('latest.participants', { count: meeting.participants.length })}
                      </span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card.Content>
      </Card>
    </div>
  );
}

/** Same layout as `Dashboard`, shown while the session and the meetings load. */
export function DashboardSkeleton() {
  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-9 w-72 max-w-full rounded-lg" />
          <Skeleton className="h-5 w-56 max-w-full rounded-lg" />
        </div>
        <Skeleton className="h-10 w-40 rounded-full" />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-44 rounded-3xl" />
        <Skeleton className="h-64 rounded-3xl md:col-span-2" />
      </div>
    </>
  );
}
