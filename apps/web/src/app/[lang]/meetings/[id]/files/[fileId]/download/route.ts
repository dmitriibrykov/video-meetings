import { hasLocale } from 'next-intl';
import routing from '@/i18n/routing';
import { apiFetch } from '@/lib/dal';
import { isUuid } from '@/lib/meeting-files';

/**
 * Downloads a meeting file: asks the api for a short-lived presigned URL and redirects (302) the
 * browser to storage. It works as a plain `<a href>`: every click gets a fresh URL, the file
 * bytes never pass through Next, and the access token stays in the httpOnly cookie (neither the
 * HTML nor the URL carries it, only an S3 signature). Without a session `src/proxy.ts`, or
 * `apiFetch` on a rejected token, sends the user to sign-in.
 */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/[lang]/meetings/[id]/files/[fileId]/download'>,
) {
  const { lang, id, fileId } = await ctx.params;
  if (!hasLocale(routing.locales, lang) || !isUuid(id) || !isUuid(fileId)) {
    return notFound();
  }

  const response = await apiFetch(`/meetings/${id}/files/${fileId}/download`, {}, lang);
  if (!response) return new Response(null, { status: 503 });
  // The api answers 404 for a missing file and for a meeting the user cannot see alike.
  if (response.status === 404) return notFound();
  if (!response.ok) return new Response(null, { status: 502 });

  const { url } = (await response.json()) as { url: string };
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      'Cache-Control': 'private, no-store',
      // Keep the meeting URL out of the storage server's logs.
      'Referrer-Policy': 'no-referrer',
    },
  });
}

const notFound = () => new Response(null, { status: 404 });
