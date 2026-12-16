# PRD: Meeting files — upload, storage, previews and the meeting page

**Date**: 2026-12-15
**Status**: Draft

## Goal

Meeting owners and participants can attach documents and recordings to a meeting, keep them in one place, and view them on a meeting page without downloading them first. This way materials and recordings are not scattered across email and chats.

## User stories

- An owner or participant opens a meeting from the dashboard → sees the meeting page with its title, date, participants and a files panel.
- An owner or participant uploads a document (PDF, image, slides, text) → the file appears in the meeting's file list with its name, size, uploader and upload date.
- An owner or participant uploads a meeting recording (audio/video) → the recording appears in the list and can be played on the page.
- A user opens a file from the list → sees a preview: an image inline, the first page of a PDF, or a recording in a player with a poster frame.
- A user downloads a file → gets the original file with its original name.
- The uploader or the meeting owner deletes a file → it disappears from the list and can no longer be downloaded.
- A user uploads a file of an unsupported type or over the size limit → the upload is rejected with a clear message and nothing is saved.
- A user who is not the owner or a participant requests a meeting's files or a file link → gets "not found", the same response as for a missing meeting.

## Scope

- A meeting page `/[lang]/meetings/:id`, reached from the meeting cards on the dashboard. It shows the meeting details and a files panel.
- Files panel: upload with a file picker and drag-and-drop, upload progress, a list of files (name, type icon, size, uploader, date, preview state), preview, download and delete.
- Two kinds of file, with separate allowed types and size limits:
  - **Documents**: PDF, PNG, JPEG, WebP, plain text, Markdown, DOCX, PPTX, XLSX.
  - **Recordings**: MP4, WebM, MP3, M4A, WAV.
- File contents go to object storage, not to the database. Each file has a database record: meeting, uploader, original name, MIME type, size, storage key, kind (document or recording), preview state (`pending`, `ready`, `failed`, `unsupported`) and timestamps.
- Processing after upload:
  - Type and size checks based on the file's actual content, not only its extension.
  - Previews: a thumbnail for images, the first page for PDFs and a poster frame for videos. Audio and Office files get a generic icon (`unsupported`).
  - Previews are made in the background. An upload finishes without waiting for its preview, and the list shows the preview state.
- Permissions: anyone who can see the meeting (the owner or an invited participant) can list, preview, download and upload. Only the uploader or the meeting owner can delete.
- All UI text is available in `en` and `ru`.
- When a meeting is deleted, its files and their stored objects are deleted too. Meeting deletion does not exist yet, so this covers the cascade only.

## Out of scope

- Live video calls and the in-call room. Here the meeting page has no video, and files are not shared in real time during a call.
- Recording the meeting in the app. Recordings are only uploaded as existing files.
- Transcription, summaries or any AI processing of the contents.
- Virus or malware scanning.
- Viewing Office documents in the browser, and PDF pages beyond the first.
- Versions, renaming, folders, comments on files.
- Public or shareable links for people outside the meeting.
- Live list updates for other users who have the page open. The list updates when the page is reloaded.
- Storage quotas per user or per meeting.

## Technical limitations

- **No storage service yet.** The project has only Postgres. File storage needs a new component. Decided: an S3-compatible service, with Garage in `docker-compose.yml` for local development (MinIO community images are no longer published). It also needs new environment variables and documentation updates (root `CLAUDE.md`, `apps/api/CLAUDE.md`, `.env.example`).
- **Large recordings.** Sending files of several hundred MB through the Next.js server and the Nest API is slow and uses a lot of memory. The solution must handle the recordings size limit without loading a whole file into memory. Server Actions also have a small default body limit.
- **Auth is a Bearer token in an httpOnly cookie on the web side.** The browser cannot call the API directly with that token. Downloads, previews and recording playback must work without exposing the token to client JavaScript.
- **Preview generation needs native tools** (e.g. ffmpeg for video frames, a PDF renderer). It increases the local setup and the build requirements, and it can fail. `failed` must be a normal state, not a crash.
- **No background job queue exists.** Making previews asynchronously needs some kind of worker or job mechanism. If the API restarts, previews in progress must not stay `pending` forever.
- **Participants are stored as emails** (`Meeting.participants: String[]`). Participants are identified by email, but a file's uploader must be a registered `User`.
- **Size limits** (decided): documents up to 100 MB, recordings up to 2 GB.

## Acceptance criteria

- [ ] Clicking a meeting card on the dashboard opens `/[lang]/meetings/:id` with the meeting's title, date, participants and files panel.
- [ ] Opening the page for a missing meeting, a meeting the user cannot see, or a malformed id shows the 404 page.
- [ ] A signed-out user who opens a meeting page is sent to the sign-in page.
- [ ] The owner can upload a 5 MB PDF. Afterwards the list shows it with the correct name, size, uploader email and date, and a database record exists for it.
- [ ] An invited participant (a registered user whose email is in `participants`) can upload a file to the meeting.
- [ ] A user who is neither the owner nor a participant gets 404 for listing, uploading, downloading, previewing and deleting files of that meeting.
- [ ] Uploading a 101 MB PDF (over the document limit) is rejected with a localized error. No database record or stored object is left behind.
- [ ] Uploading a recording over the recording limit is rejected the same way.
- [ ] A file renamed from `.exe` to `.pdf` is rejected as an unsupported type.
- [ ] Uploading a 500 MB MP4 completes successfully, and progress is shown while it uploads.
- [ ] Within 60 seconds of upload, a PNG, a PDF and an MP4 each have the preview state `ready` and show a thumbnail in the list.
- [ ] An MP3 and a DOCX get the preview state `unsupported` and show a type icon.
- [ ] A corrupted PDF gets the preview state `failed`. The file can still be downloaded, and the page does not break.
- [ ] An uploaded MP4 or MP3 plays in a player on the meeting page, and seeking works.
- [ ] Downloading a file returns the same bytes as the original (matching checksum) with its original file name.
- [ ] The uploader can delete their own file, and the owner can delete any file in the meeting. A participant cannot delete another participant's file (403 or a hidden button, and the API refuses).
- [ ] After a file is deleted, it disappears from the list and its download and preview links return 404. Its stored object is removed.
- [ ] The access token never appears in client-side JavaScript, in page HTML or in file URLs.
- [ ] All new UI text is translated in `en` and `ru`.
- [ ] The files panel can be used with a keyboard only (upload, open, download, delete), and every control has an accessible name.
