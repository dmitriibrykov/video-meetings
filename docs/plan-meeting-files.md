# Plan: Meeting files — upload, storage, previews and the meeting page

**PRD:** [docs/prd-meeting-files.md](prd-meeting-files.md)
**Date:** 2026-12-16

Decisions this plan relies on:

- **Storage:** S3-compatible, with Garage v2.3 in `docker-compose.yml` locally (MinIO community images are no longer published). Browsers upload directly with a presigned POST whose policy pins the key, type and exact size, and download with short-lived presigned URLs. The api creates the URLs, and the web server passes them to the browser. Large files never go through Next/Nest, and the access token stays on the server.
- **Size limits:** documents up to 100 MB, recordings up to 2 GB.

## Implementation phases

### Phase 1: Storage and minimal file API (tracer bullet)

**Goal:** You can attach a file to a meeting and get it back through the API. One path runs end to end: request an upload, the browser or client sends the file to storage, the api confirms it, then lists it and gives a download link. Only the access checks are in place; there is no type checking yet.
**Covers:** back-end / DB

**Tasks:**

- [x] Add Garage to `docker-compose.yml`: a service, volumes, and an idempotent setup script (run by `db:up`) that creates the bucket and CORS allowing POST/GET from the web origin. Add the `S3_*` variables (internal endpoint, public endpoint, bucket, keys) to `.env.example` and to the Zod env schema.
- [x] Add a `MeetingFile` Prisma model and migration, with `onDelete: Cascade` from `Meeting`. Fields: meeting, uploader (`User`), original name, MIME type, size, storage key, kind, upload status, preview state and timestamps.
- [x] Add a `StorageModule` with a `StorageService` that wraps the S3 client: presigned upload (POST policy), presigned download (`Content-Disposition` with the original file name), object metadata (HEAD), first-bytes read and delete.
- [x] Add a `MeetingFilesModule` behind `JwtAuthGuard`, using the meetings visibility rule (404 when the meeting isn't visible). Endpoints: `POST /meetings/:id/files` creates the record and returns the presigned upload; `POST …/files/:fileId/complete` checks that the object exists and marks it uploaded; `GET …/files` lists uploaded files with the uploader's email; `GET …/files/:fileId/download` returns a presigned URL.
- [x] Add unit tests for the service and controller (owner, participant, outsider → 404), plus one e2e test of the whole flow against Postgres + Garage. Update `apps/api/CLAUDE.md` and the root `CLAUDE.md` (Garage, env, modules).

**When ready:** With `npm run db:up`, a script or e2e test signs in as the owner and as a participant, uploads a 5 MB PDF through the presigned URL, sees it in `GET /meetings/:id/files`, and downloads exactly the same bytes (matching checksum) with the original file name. A third user gets 404 on every endpoint. Lint, typecheck, tests and format:check pass.

### Phase 2: Meeting page with upload, list and download

**Goal:** Users work with files in the browser: open a meeting from the dashboard, upload a file with progress, see the list and download.
**Covers:** front-end

**Tasks:**

- [x] Add a `/[lang]/meetings/[id]` page (server) behind the DAL. It shows the title, date and participants, and calls `notFound()` when the api returns 404 or the id is malformed. Make the dashboard meeting cards link to it.
- [x] Add `src/lib/meeting-files.ts` (the `MeetingFile` type and `getMeetingFiles()` through `apiFetch`) and Server Actions that start an upload, complete it and get a download URL. The token never leaves the server.
- [x] Add a files panel (client): a file picker, an upload straight to the presigned URL with a progress bar (XHR), a completion call, then `refresh()`. Show the list with type icon, name, size, uploader email and date, and a download button.
- [x] Translate all new text into `en` and `ru`. Add an empty state for a meeting with no files.
- [x] Check the page with the `ui-ux-pro-max` skill and Playwright: open from the dashboard, upload a PDF and a 500 MB MP4 with progress, download, 404 for a stranger's meeting, redirect to sign-in when signed out. Update `apps/web/CLAUDE.md` (Structure).

**When ready:** In the browser, the owner and an invited participant can each upload a file from the meeting page and see it in the list with the correct metadata. The download returns the original file. A 500 MB MP4 uploads with visible progress. A missing or foreign meeting shows 404, and a signed-out user is sent to sign-in. Checking the page HTML and the JS bundles shows no access token.

### Phase 3: Validation, size limits and deletion (API)

**Goal:** The api accepts only allowed file types and sizes, never leaves stray objects or records, and lets the right people delete files.
**Covers:** back-end / DB

**Tasks:**

- [x] Define the two kinds, with allowed MIME types and limits: documents (PDF, PNG, JPEG, WebP, TXT, MD, DOCX, PPTX, XLSX) up to 100 MB, recordings (MP4, WebM, MP3, M4A, WAV) up to 2 GB. Reject an unsupported type or size when the upload is requested. The presigned POST already enforces the exact declared size (`content-length-range`) since Phase 1.
- [x] When an upload completes, read the final copy's real size and first bytes (never the reusable upload key), and detect the type from the content (magic bytes). On a mismatch or limit breach, delete the object and the record and return an error code the web can translate.
- [x] Clean up abandoned uploads: records that never complete are removed together with their objects after a timeout.
- [x] Add `DELETE /meetings/:id/files/:fileId`: allowed for the uploader or the meeting owner (403 for other participants, 404 for outsiders). It removes the record and the object, and the download URLs for that file return 404 afterwards. Add a service method that removes all of a meeting's objects, to be used by a future meeting deletion together with the DB cascade.
- [x] Add unit tests for type detection, limits, cleanup and delete permissions, and e2e tests for a 101 MB PDF, an over-limit recording and an `.exe` renamed to `.pdf`: none of them leaves a record or an object.

**When ready:** The API tests show that over-limit and spoofed files are rejected with stable error codes and leave nothing in Postgres or the S3 storage. The uploader and the owner can delete, another participant gets 403 and an outsider gets 404. A deleted file's object is gone.

### Phase 4: Validation errors, delete, drag-and-drop and accessibility in the UI

**Goal:** The files panel handles rejections and deletion clearly, and it is fully usable with a keyboard.
**Covers:** front-end

**Tasks:**

- [ ] Check type and size on the client before uploading, and show the api's rejection codes as translated (`en`/`ru`) error messages.
- [ ] Add a delete button with confirmation, shown only to the uploader and the meeting owner. Handle the 403/404 responses from the api.
- [ ] Add a drag-and-drop area next to the file picker.
- [ ] Make it keyboard-only and accessible: upload, open, download and delete are reachable by Tab and work with Enter/Space; every control has an accessible name; progress and errors are announced (`aria-live`).
- [ ] Check it with the `ui-ux-pro-max` skill and Playwright: over-limit and spoofed files, deleting as uploader, owner and another participant, a keyboard-only pass.

**When ready:** In the browser, a 101 MB PDF, an over-limit recording and a renamed `.exe` each show a translated error and nothing appears in the list. Delete works for the uploader and the owner and is not offered to other participants. Drag-and-drop uploads work. The whole panel can be used with the keyboard alone.

### Phase 5: Background previews (API)

**Goal:** Uploaded files get previews in the background, and every file ends up in a final preview state.
**Covers:** back-end / DB

**Tasks:**

- [ ] Add a background preview job, started when an upload completes and not blocking it. At api startup and on a timer, re-run previews stuck in `pending`, so a restart never leaves them `pending` forever.
- [ ] Generate previews: a resized thumbnail for PNG/JPEG/WebP, a first-page image for PDF, and a poster frame for MP4/WebM (ffmpeg). Store them in the bucket under a preview key and set the state to `ready`.
- [ ] Set audio and Office files to `unsupported`. Any processing error (e.g. a corrupted PDF) sets `failed`, is logged, and does not affect the file or the api.
- [ ] Add `GET …/files/:fileId/preview` (a presigned URL, 404 when there's no preview or the file is deleted) and include `previewState` in the list. Delete a file's preview object together with the file.
- [ ] Add unit tests for state changes and recovery, and e2e tests showing PNG/PDF/MP4 → `ready` within 60 seconds, MP3/DOCX → `unsupported` and a corrupted PDF → `failed`. Document the native tools (ffmpeg, PDF renderer) and the job in `apps/api/CLAUDE.md` and the root `CLAUDE.md`.

**When ready:** After upload, the API reports `ready` with a preview URL for a PNG, a PDF and an MP4 within 60 seconds, `unsupported` for an MP3 and a DOCX, and `failed` for a corrupted PDF, which can still be downloaded. Restarting the api during processing leaves no file stuck in `pending`.

### Phase 6: Previews and playback in the UI

**Goal:** Users see thumbnails in the list, open previews, and play recordings on the meeting page.
**Covers:** front-end

**Tasks:**

- [ ] Show the preview state in the list: the thumbnail when `ready`, a "processing" indicator when `pending`, and the type icon when `unsupported` or `failed`.
- [ ] Add a preview viewer (a HeroUI modal): a large image for images, the first-page image for PDFs. A `failed` file can still be downloaded, and the viewer shows a fallback.
- [ ] Add a player for recordings: `<video>` with the poster frame for MP4/WebM and `<audio>` for MP3/M4A/WAV, from presigned URLs (range requests, so seeking works).
- [ ] Translate the new text into `en`/`ru`, and make the viewer and player keyboard-accessible with accessible names.
- [ ] Check it with the `ui-ux-pro-max` skill and Playwright: thumbnails after a reload, the image and PDF preview, MP4 and MP3 playback with seeking, a corrupted PDF that doesn't break the page.

**When ready:** In the browser, after a reload the list shows thumbnails for a PNG, a PDF and an MP4, and type icons for an MP3, a DOCX and a corrupted PDF. Opening a file shows its preview. The MP4 and MP3 play with working seeking. The page stays usable with the keyboard, and there's no access token in the HTML, JS or URLs.

## Acceptance criteria coverage

| PRD acceptance criterion                                      | Phase                      |
| ------------------------------------------------------------- | -------------------------- |
| Meeting page opens from the dashboard                         | 2                          |
| 404 for missing, foreign or malformed id                      | 1 (API), 2 (page)          |
| Signed-out user is sent to sign-in                            | 2                          |
| Owner uploads a 5 MB PDF, list and DB record are correct      | 1, 2                       |
| Invited participant can upload                                | 1, 2                       |
| Outsider gets 404 on all file operations                      | 1, 3 (delete), 5 (preview) |
| 101 MB PDF is rejected, nothing left behind                   | 3, 4                       |
| Over-limit recording is rejected                              | 3, 4                       |
| `.exe` renamed to `.pdf` is rejected                          | 3, 4                       |
| 500 MB MP4 uploads with progress                              | 2                          |
| PNG/PDF/MP4 previews ready within 60 s                        | 5, 6                       |
| MP3/DOCX are `unsupported` with a type icon                   | 5, 6                       |
| Corrupted PDF is `failed`, still downloadable                 | 5, 6                       |
| MP4/MP3 play with seeking                                     | 6                          |
| Download returns the same bytes and the original name         | 1, 2                       |
| Delete permissions (uploader, owner, not another participant) | 3, 4                       |
| Deleted file: gone from list, 404 links, object removed       | 3, 4                       |
| Access token never exposed                                    | 2, 6                       |
| `en`/`ru` translations                                        | 2, 4, 6                    |
| Keyboard-only use, accessible names                           | 4, 6                       |
