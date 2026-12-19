import { hasLocale } from 'next-intl';
import routing from '@/i18n/routing';
import { apiFetch } from '@/lib/dal';
import { isUuid } from '@/lib/meeting-files';

/**
 * The URL a recording plays from, as JSON `{ url }`: the api's presigned `inline` GET (valid for
 * hours; storage answers the media element's Range requests, so seeking works). The player asks
 * for it when it opens and again when it expires mid-playback. A Route Handler rather than a
 * Server Action: actions run one at a time, so the player would wait behind an upload's
 * `completeUpload`. The access token stays in the httpOnly cookie; the URL carries only an S3
 * signature. Errors are statuses without a body: 404 (no such recording, or not visible), 503
 * (api unavailable), 502 (any other api failure). Without a valid session the request is
 * redirected to sign-in, like any page.
 */
export async function GET(
  _request: Request,
  ctx: RouteContext<'/[lang]/meetings/[id]/files/[fileId]/playback'>,
) {
  const { lang, id, fileId } = await ctx.params;
  if (!hasLocale(routing.locales, lang) || !isUuid(id) || !isUuid(fileId)) {
    return status(404);
  }

  const response = await apiFetch(`/meetings/${id}/files/${fileId}/playback`, {}, lang);
  if (!response) return status(503);
  if (response.status === 404) return status(404);
  if (!response.ok) return status(502);

  const { url } = (await response.json()) as { url: string };
  return Response.json({ url }, { headers: { 'Cache-Control': 'private, no-store' } });
}

const status = (code: number) =>
  new Response(null, { status: code, headers: { 'Cache-Control': 'private, no-store' } });
