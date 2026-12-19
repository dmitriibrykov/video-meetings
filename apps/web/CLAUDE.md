@AGENTS.md

# web — Next.js

Frontend of the video meetings service. Monorepo-wide rules are in the root `CLAUDE.md`. When this app's stack, structure, commands or environment variables change, update this file (see "Keeping documentation up to date" in the root `CLAUDE.md`).

## Stack

- Next.js 16, App Router, React 19, TypeScript strict.
- Tailwind CSS 4 (via `@tailwindcss/turbopack`, no `tailwind.config` — configuration lives in `src/app/globals.css`).
- UI components: **HeroUI v3** (`@heroui/react` + `@heroui/styles`, built on React Aria; `tailwind-variants` is its peer dependency). `src/app/globals.css` imports `tailwindcss` first, then `@heroui/styles`; HeroUI provides the theme variables (`--background`, `--foreground`, `--accent`, …); override them only in `globals.css` under `@layer theme { :root { … } }`, and restyle components there under `@layer components` (see HeroUI's `guides/theming-for-agents.md`). Current overrides: `--accent` and `--muted` are darker than HeroUI's defaults so white-on-accent and muted text meet WCAG AA (4.5:1), and `.input-group` is at least 44px tall below `md` (touch target size). No provider is needed. Use the v3 API only: compound components (`<Card><Card.Header>`), `onPress` instead of `onClick`, semantic variants (`primary`, `secondary`, `danger`…). Docs for the installed version: `../../node_modules/@heroui/react/docs/llms.txt`. Dark mode is toggled by `class="dark"` / `data-theme="dark"` on `<html>` (no theme switching is set up yet).
- **react-aria-components** directly, only for what HeroUI v3 does not wrap: `DropZone` and `FileTrigger` (the files panel's drag-and-drop and picker). Keep its version in line with the one `@heroui/react` depends on.
- Icons: **lucide-react** (decorative icons get `aria-hidden`). Do not hand-write inline SVG icons.
- Form validation: **Zod 4** (same version as the api); web schemas mirror the api's rules.
- `cacheComponents` and `partialPrefetching` are enabled in `next.config.ts`.
- Docs for this exact Next.js version are in `node_modules/next/dist/docs/`. In the monorepo, packages are hoisted to the root `node_modules`, so the path from this folder is `../../node_modules/next/dist/docs/`.

## Structure

- `src/app/[lang]/` — App Router routes; every route lives under the `[lang]` root segment (the root `layout.tsx` is here, it 404s on an unknown locale, loads Geist with the `cyrillic` subset for `ru`, and sets the translated title template and description from the `metadata` namespace).
- `src/app/favicon.ico` — stays at the app root, outside `[lang]`, so it is served at `/favicon.ico`.
- `src/app/[lang]/not-found.tsx` — translated 404 page for every route (unknown paths and `notFound()` calls).
- `src/app/[lang]/page.tsx` — home page, signed-in users only. The header (`AppHeader`) is the static shell; the rest lives in `_home/` and streams in under `<Suspense>`:
  - `_home/dashboard.tsx` — `Dashboard` (server): gets the session and the meetings from the DAL (`src/lib/dal.ts`); shows the greeting, the meetings count and the 3 most recently added meetings, each linking to its meeting page. `DashboardSkeleton` is its fallback.
  - `_home/create-meeting.tsx` (client) — "New meeting" button + HeroUI `Modal` form.
  - `_home/actions.ts` — Server Action `createMeeting` (`POST /meetings`, then `refresh()`); `_home/schema.ts` — create-meeting Zod schema + form state type.
- `src/app/[lang]/meetings/[id]/` — meeting page, for the owner and invited participants. `page.tsx` renders `AppHeader` and a back link as the static shell and passes the `id` (a promise) to the sections under `<Suspense>`:
  - `_meeting/meeting-details.tsx` — `MeetingDetails` (server): `getMeeting(id)`; title, date, participants and, once the meeting is known to be visible, the files panel in its own `<Suspense>`. Calls `notFound()` when the api answers 404 (missing or not visible) or the id is not a UUID. With Cache Components this happens after streaming starts, so the 404 page is served with status 200 and a `noindex` meta tag.
  - `_files/files-panel.tsx` — `FilesPanel` (server): `getMeetingFiles()`; the list (thumbnail, name, size, uploader email, date, download link, and `delete-file-button.tsx` when the api's `canDelete` is set) and `file-upload.tsx` (client): a React Aria `DropZone` (drag and drop, or paste into its keyboard-focusable drop target) around a `FileTrigger` picker → client checks from `file-kinds.ts` → `startUpload` → XHR POST to storage with a progress bar (throttled to one update per frame, cancelable) → `completeUpload`. One file at a time: a drop during an upload is refused with a note, never handed to the browser (which would open the file in the tab), and a window-level guard does the same for files dropped next to the zone.
  - `_files/file-kinds.ts` — client copy of the api's upload allowlist (`apps/api/src/meeting-files/file-kinds.ts`): extensions, kinds, the MIME types browsers report and the per-kind limits (documents 100 MB, recordings 2 GB). `checkFile()` rejects what the api would reject at request time, so an oversized or unsupported file never starts uploading; the api still checks everything, including the content. Keep the two in sync.
  - `_files/file-thumbnail.tsx` — the row's tile from the api's `previewState`: the thumbnail (`thumbnailUrl`, a 160 px square) when `ready`, a spinner (and "Preparing preview…" in the row) when `pending`, the type icon from `file-icon.tsx` when `unsupported` or `failed`. `_files/pending-previews-refresh.tsx` (client) calls `router.refresh()` with a backoff (3 s up to 15 s, for at most 10 minutes from the last change in the set of pending files, paused in a hidden tab) while any preview is `pending`, so thumbnails appear without a reload. The api signs preview URLs for fixed 15-minute windows and lets the browser cache them, so a refresh does not download the images again.
  - `_files/file-viewer.tsx` (client) — for files `canOpen()` accepts (`_files/preview-kinds.ts`: recordings, images, PDFs) the thumbnail is the trigger button of a HeroUI `Modal` with a download link: images and PDFs show the large preview (a PDF's first page), a "being prepared" note while `pending` and a fallback when `failed`, with a persistent `role="status"` region announcing a change while open; recordings mount `_files/media-player.tsx` (client), a native `<video>` (poster frame) or `<audio>` with `aria-label`. The player gets its URL from `files/[fileId]/playback/route.ts` when it opens; on a playback error (an expired URL) it gets a new one at most every 30 s and resumes at the last position or seek target.
  - `_files/delete-file-button.tsx` (client) — HeroUI `AlertDialog` confirmation (Escape cancels) → `deleteFile`. The dialog stays open until the refreshed list drops the row; then focus moves to the panel heading, because the button that opened it is gone.
  - `_files/files-announcer.tsx` (client) — the panel's `role="status"` live region and focus target, provided above the list so announcements (upload milestones, results, deletions) survive the re-render that removes a row. While a modal dialog is open React Aria makes the rest of the page `inert`, which silences the region, so `announce()` waits until it is not inside an `inert` subtree. Errors are `role="alert"` and take focus.
  - `_files/actions.ts` — Server Actions `startUpload` (`POST /meetings/:id/files`, returns the file id and the presigned POST), `completeUpload` (`POST …/files/:fileId/complete`), and `deleteFile` (`DELETE …/files/:fileId`), `completeUpload` and `deleteFile` call `refresh()` on success (`deleteFile` also on a 404, the file being gone already). Failed api responses map to the api's stable `{ code }` (`fileTooLarge`, `unsupportedType`, `typeMismatch`, `uploadIncomplete`, `forbidden`), or `notFound` for a 404. `_files/schema.ts` — the file metadata Zod schema (mirrors the api's `createFileSchema`) and `FilesErrorCode`, the keys of `meeting.files.errors` (`fileTooLarge` takes a `kind` argument to name the right limit).
  - `files/[fileId]/playback/route.ts` — Route Handler returning JSON `{ url }`: a recording's inline presigned URL from the api (`GET …/files/:fileId/playback`), `no-store`; 404 / 503 / 502 without a body. A Route Handler, not a Server Action, because actions run one at a time and the player would wait behind an upload's `completeUpload`. On an expired session it redirects to sign-in, and the player follows by navigating there.
  - `files/[fileId]/download/route.ts` — Route Handler: gets a presigned download URL from the api (`GET …/files/:fileId/download`) and redirects (302) to it; 404 when the api answers 404 or an id is not a UUID. A plain `<a href>`, so every click gets a fresh URL.
- `src/app/[lang]/auth/login/` — sign-in page (`POST /auth/login`, then redirect to `/`); same file layout as `auth/register/`.
- `src/app/[lang]/auth/register/` — sign-up page: `page.tsx` (server), `register-form.tsx` (client, HeroUI form with `useActionState`), `actions.ts` (Server Action calling `POST /auth/register`), `schema.ts` (Zod schema + form state type).
- `src/components/` — components shared between routes: `auth-shell.tsx` (centered card layout of the sign-in and sign-up pages), `app-header.tsx` (header of the signed-in pages: the app name linking to the dashboard and `logout-button.tsx`, a client component calling the `logout` Server Action in `logout-action.ts`).
- `src/lib/api.ts` — `API_URL` (server-only api base URL).
- `src/lib/session.ts` — the httpOnly `access_token` cookie: `setSession()` (expiry taken from the JWT `exp`), `getSession()` (token + email, decoded, **not verified**), `clearSession()`. Pages and actions do not call `getSession()` directly; they go through the DAL.
- `src/lib/dal.ts` — Data Access Layer (`server-only`): `verifySession()` and `apiFetch()`, see "Authentication" below.
- `src/lib/meeting-files.ts` — `MeetingFile` (with the api's `canDelete`, `previewState`, `previewUrl` and `thumbnailUrl`), `PreviewState` and `PresignedUpload` types, `isUuid()` and `getMeetingFiles(meetingId)` (`GET /meetings/:id/files` through `apiFetch`).
- `src/lib/meetings.ts` — `Meeting` type, `getMeetings()` (`GET /meetings`) and `getMeeting(id)` (`GET /meetings/:id`, memoized per request; returns `ok` / `notFound` / `error`), both through `apiFetch`.
- `public/` — static assets.
- `.lintstagedrc.json` — pre-commit task for staged files (ESLint); see "Git hooks" in the root `CLAUDE.md`.
- Import alias: `@/*` → `src/*`.

## Internationalization

- **next-intl** with locales `en` (default) and `ru`, always prefixed in the URL (`/en/...`, `/ru/...`).
  - `src/i18n/routing.ts` — locales config.
  - `src/i18n/navigation.ts` — locale-aware `Link`, `redirect`, `usePathname`, `useRouter`; use them instead of `next/link` / `next/navigation`. It is a separate file on purpose: `src/proxy.ts` imports `routing.ts`, and `createNavigation` pulls in `next/root-params`, which breaks the proxy bundle.
  - `src/i18n/request.ts` — request config; reads the locale from `next/root-params` (`lang()`).
  - `src/proxy.ts` — the optimistic auth check (see "Authentication" below), then the next-intl middleware (locale detection and redirects).
  - `messages/<locale>.json` — catalogs, one namespace per route (`home`, `login`, `register`, …).
- **Server Actions cannot translate**: `next/root-params` is unavailable there, so `getTranslations`/`getLocale` fail. Actions return error codes (keys of the route's `errors` namespace, typed as a union, e.g. `RegisterErrorCode`) and the client component translates them; Zod messages in shared schemas are such codes too. If an action needs the locale (e.g. for `redirect`), the client passes it via `action.bind(null, locale)`.
- Page titles: `generateMetadata` with `getTranslations`.
- All user-facing strings are rendered with `useTranslations` from `next-intl`,
  never hardcoded in components.
- Each message referenced by `useTranslations` should match an entry in `messages/en.json`,
  other locales are handled by translators.
- Use descriptive, yet short, key names like `title` and `description` instead of repeating
  the current source string.
- Use ICU arguments instead of string concatenation to give translators the flexibility
  to change the order of words within a sentence.
- After changing messages, run `npx eloqnt lint` and fix the reported errors.

## Authentication

Every page under `[lang]` needs a signed-in user unless its path is in `PUBLIC_PATHS` in `src/proxy.ts` (now `/auth/login` and `/auth/register`); new routes are protected by default. The check has two layers, as recommended by Next's authentication guide (`../../node_modules/next/dist/docs/app/guides/authentication.md`):

1. **Proxy (optimistic)** — `src/proxy.ts` redirects to `/<locale>/auth/login` when the `access_token` cookie is missing, before anything renders. It does not verify the cookie (Proxy runs on every request, prefetches included), so it is not the security boundary.
2. **Data Access Layer** — `src/lib/dal.ts` (`server-only`), used by every Server Component and Server Action that needs the user:
   - `verifySession(locale?)` returns `{ token, email }` or redirects to sign-in; memoized per request with React `cache`.
   - `apiFetch(path, init?, locale?)` calls the api with `Authorization: Bearer <token>`, redirects to sign-in on a 401, and returns `null` when the api is unreachable. Put new authenticated api calls in `src/lib/*` functions built on it (like `getMeetings()`).
   - Server Components may omit `locale`; Server Actions must pass their validated bound locale (`getLocale()` fails in actions).
   - The web app cannot check the JWT signature; the api does on every `apiFetch`. Render session fields (the email) only together with data loaded through `apiFetch`, so a forged cookie ends in a redirect.
   - Components that call the DAL read request data, so they render inside `<Suspense>` (Cache Components).

Not used on purpose: client hooks (cannot read the httpOnly cookie, check only after render, protect nothing on the server), HOCs (cover pages but not Server Actions), and auth checks in layouts (layouts do not re-render on client navigation). The sign-in page does not redirect signed-in users away: with a token the api rejects, that would loop between the two pages.

## Commands

```bash
npm run dev -w web         # http://localhost:3000
npm run build -w web
npm run lint -w web        # ESLint
npm run typecheck -w web   # next typegen && tsc --noEmit
```

## Notes

- `PageProps<'/route'>` and `LayoutProps<'/route'>` are global types generated by `next typegen`. That is why `typecheck` runs `next typegen` first; plain `tsc` fails without it.
- Components are server components by default. Add `'use client'` only where state, effects or browser APIs are actually needed (for video meetings: WebRTC, media devices).
- **Talking to the api**: only from the server (Server Actions, Server Components), never from the browser — the api has no CORS and the access token must not reach client JS. The base URL is `API_URL` (default `http://localhost:4000`), documented in `apps/web/.env.example`; Next loads env files from `apps/web/`, not from the monorepo root `.env`. After sign-in or sign-up the token is kept in the httpOnly `access_token` cookie (`src/lib/session.ts`); send it to the api as `Authorization: Bearer <token>`.
- **File bytes never pass through Next**: the browser uploads straight to storage with the presigned POST from `startUpload` (an XHR `FormData` with the policy fields first and the file last), downloads through the redirecting Route Handler, loads previews from the list's presigned `thumbnailUrl` / `previewUrl` and plays recordings from the URL the playback Route Handler returns (storage answers the media element's Range requests). Preview images are plain `<img>` (with `referrerPolicy="no-referrer"`), not `next/image`: their presigned URLs expire, so the optimizer could not cache them; the browser caches them instead. Presigned URLs and POST policies carry an S3 signature, not the access token, so they may reach client JS; Server Actions only exchange small JSON.
- Do not call `Date.now()` / `new Date()` while rendering request-time components; Cache Components rejects it during prerendering.
- **Private folders** (`_name/`) hold a route's components and actions when they would clutter the segment, e.g. `src/app/[lang]/_home/` (the home page sits in the root segment next to `layout.tsx`).
- **Forms with Server Actions + HeroUI**: dispatch the action from `onSubmit` (`event.preventDefault()`, then `startTransition(() => formAction(formData))`) rather than `<Form action={…}>` — React resets the form after a form action and React Aria clears even controlled fields, wiping user input on a server error. Pass server field errors to `<Form validationErrors>` so they show in each field's `FieldError`.
- **Client-side validation**: give each `TextField` a `validate` that runs the field's Zod schema and translates its error code. Its result overrides the browser's own messages for `required` / `type` / `minLength`, which are in the browser's language rather than the page's. Keep `isRequired` and `type` for the asterisk and the mobile keyboard.
- **Form-level errors**: HeroUI's `Alert` has no live-region role. Give it `role="alert"` and `tabIndex={-1}`. After a server error, move focus to the alert, or to the first `aria-invalid` input for field errors. React Aria does this only for client-side errors.
- **Links that look like buttons** (e.g. the file download link) in Server Components: use a plain `<a>` with `buttonVariants` from `@heroui/styles` (not `@heroui/react`, whose components are client-only); HeroUI's focus ring applies to it.
- **Touch targets**: controls in panels are at least 44px below `md` (`max-md:h-11` / `max-md:size-11` on HeroUI's 40px buttons). User content such as file names and emails wraps (`[overflow-wrap:anywhere]`) instead of being truncated, so keyboard users never need a hover tooltip to read it.
- `AGENTS.md` is generated and updated by `next dev` itself — do not edit it manually; put your own rules here.

## Test user

No data leaks, it's a test user!
Login: dmitriysemenov1994th@gmail.com
Password: 12341234
