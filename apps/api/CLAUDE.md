@AGENTS.md

# api — NestJS

Backend of the video meetings service. Monorepo-wide rules are in the root `CLAUDE.md`. When this app's stack, structure, commands or environment variables change, update this file (see "Keeping documentation up to date" in the root `CLAUDE.md`).

## Stack

- NestJS 12 on Express (`@nestjs/platform-express`), TypeScript strict.
- **ESM only** (`"type": "module"`): relative imports end in `.js`, there is no `__dirname` — use `import.meta.dirname`.
- **Database**: PostgreSQL via **Prisma 7** (`prisma-client` generator + `@prisma/adapter-pg` driver adapter, no Rust query engine). Config in `prisma.config.ts`, schema in `prisma/schema.prisma`, migrations in `prisma/migrations/`. The client is generated into `src/generated/prisma/` (gitignored, excluded from Oxlint/Prettier) by `postinstall`; import it as `../generated/prisma/client.js`. After changing the schema run `npm run prisma:migrate -w api` (Prisma 7 does not regenerate the client on migrate — run `prisma:generate` too).
- **Configuration**: `@nestjs/config`, global. Variables are validated at startup with Zod in `src/config/env.ts`; read them through `ConfigService<Env, true>`. `.env` is looked up in `apps/api/` first, then the monorepo root (relative to the working directory, i.e. `apps/api` when run via `-w api`). `prisma.config.ts` loads the same files.
- **Object storage**: S3 API through the AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@aws-sdk/s3-request-presigner`); Garage locally (see the root `CLAUDE.md`). Variables: `S3_ENDPOINT` (what the api calls), `S3_PUBLIC_ENDPOINT` (what browsers reach; used only for signing, since a signature covers the host), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. The first-party `@nestjs/storage` is not used: it has no POST policy and no separate signing endpoint. Both clients use `forcePathStyle` and `requestChecksumCalculation/responseChecksumValidation: 'WHEN_REQUIRED'` (default CRC32 checksums break presigned URLs).
- **Validation**: Zod schemas with Nest's `StandardSchemaValidationPipe`, registered globally (`APP_PIPE` in `AppModule`). Declare it per parameter: `@Body({ schema: someZodSchema })`. No `class-validator`.
- **Auth**: JWT access tokens via `@nestjs/jwt` (`JWT_SECRET`, `JWT_EXPIRES_IN`), payload `{ sub: userId, email }`. Protect routes with `@UseGuards(JwtAuthGuard)` (expects `Authorization: Bearer <token>`, 401 otherwise) and read the user with the `@CurrentUser()` parameter decorator (`AuthUser = { id, email }`); import `AuthModule` to use the guard. Passwords are hashed with Node's built-in `scrypt` (`PasswordHasher`), no native dependency.
- **Scheduled jobs**: `@nestjs/schedule` (`ScheduleModule.forRoot()` in `AppModule`); declare jobs with `@Interval`/`@Cron` on a provider, and catch errors inside the job so a failing tick never crashes the api.
- Tests: Vitest (`vi.fn()`, not `jest.fn()`).
- Linter: Oxlint (`.oxlintrc.json`), not ESLint. `no-floating-promises` is an error.

## Structure

- `src/main.ts` — creates the app, listens on `PORT` (4000 by default).
- `src/app.module.ts` — root module, imports the others.
- `AppController` / `AppService` — template samples, safe to remove.
- `src/config/` — env schema and validation.
- `src/prisma/` — `PrismaModule` (global) exporting `PrismaService` (the `PrismaClient`).
- `src/storage/` — `StorageModule` exporting `StorageService`, a thin S3 wrapper: `presignUpload` (presigned POST whose policy pins the key, `Content-Type` and the exact size), `presignDownload` (presigned GET with `Content-Disposition` built by `content-disposition.ts`, RFC 6266 with a UTF-8 `filename*`), `head` (null when missing), `copy` (server-side), `readFirstBytes` (ranged GET), `detectMimeType` (`file-type` over `@tokenizer/s3`: ranged reads of only the bytes the detector needs, with a timeout and a buffer cap), `listKeys(prefix)`, `delete(keys)` (a missing key is not an error, also on Garage, which reports it as `NoSuchKey`) and `deletePrefix`. Key layout: `meetings/{meetingId}/uploads/{fileId}` (where clients upload) and `meetings/{meetingId}/files/{fileId}/{checkId}` (the final, checked and served copy; files completed before Phase 3 have `meetings/{meetingId}/files/{fileId}`), never the user's file name. `inline` downloads are only for allowlisted safe types: the response type is sent back as given.
- `src/users/` — `UsersModule`: `UsersService` (`findByEmail`, `create`) over the `users` table.
- `src/auth/` — `AuthModule`: `POST /auth/register` (201) and `POST /auth/login` (200), both take `{ email, password }` and return `{ accessToken }`. Errors: 400 invalid input, 409 email taken, 401 bad credentials (one message for unknown email and wrong password). Emails are trimmed and lowercased. Also exports `JwtAuthGuard` (`jwt-auth.guard.ts`) and `CurrentUser` / `AuthUser` (`auth-user.ts`).
- `src/meetings/` — `MeetingsModule` over the `meetings` table, all routes behind `JwtAuthGuard`: `POST /meetings` (201) takes `{ title, date, participants }` (`date` is ISO 8601 with a timezone, `participants` are emails, normalized and deduplicated) with the current user as owner; `GET /meetings` lists meetings the user owns or is a participant of (matched by email), ordered by `date`; `GET /meetings/:id` returns one of them, 404 when it is missing, not visible to the user, or the id is not a UUID. Exports `MeetingsService`; other modules reuse `findOneForUser` as the visibility check.
- `src/meeting-files/` — `MeetingFilesModule` over the `meeting_files` table (`MeetingFile`: bytes in S3, metadata in Postgres; `size` is `BigInt`, returned as a number by `toFileDto`; the preview columns are reserved for the preview job). All routes behind `JwtAuthGuard`; a meeting the user cannot see, a malformed id or a missing file give 404. Upload flow: `POST /meetings/:meetingId/files` (201) takes `{ name, size, mimeType }`, creates a `pending` row and returns `{ file, upload: { url, fields } }`; the client POSTs a multipart form with `fields` and then `file` (last) straight to storage, into the upload key; `POST …/files/:fileId/complete` (200, uploader only, idempotent) checks the upload with HEAD (409 `uploadIncomplete` while it is missing or of another size; the row stays so the client can retry), copies it to a new final key, checks that copy (size, the kind's limit, and the type detected from the content: magic bytes, or valid UTF-8 without NUL bytes for TXT/MD), then marks the row `uploaded` with the copy's key in a conditional update and removes the upload object. A rejected file loses its objects and its row (or keeps the row for the sweeper when storage cannot delete; a copy that does not match the upload only loses the copy and gives `uploadIncomplete`) and gets `unsupportedType` (an `.exe` renamed `.pdf`, unknown bytes) or `typeMismatch` (another allowed type, e.g. a PNG named `.pdf`). Real `.mp4`/`.m4a` files with 3GP or QuickTime brands and animated PNGs are accepted. A presigned POST stays reusable until it expires, so the copy is what makes a completed file immutable, and a key per attempt keeps a concurrent `complete` from overwriting a checked copy: anything that reads file content must read the row's `storageKey`. `GET …/files` lists uploaded files, newest first, with the uploader's email and `canDelete` for the current user; `GET …/files/:fileId/download` returns `{ url }`, a 5-minute presigned GET with the original name; `DELETE …/files/:fileId` (204) is allowed to the uploader and the meeting owner (`canDeleteFile`), 403 `forbidden` for other participants, and deletes the row first (links 404 at once), then the file's objects (final copy, upload, preview) best effort. The module exports `MeetingFilesService` for `deleteAllForMeeting(meetingId)`, which removes the whole `meetings/{id}/` prefix. Allowed types live in `file-kinds.ts` (the single source of truth; the web mirrors it): the type comes from the file extension, and the reported MIME type must agree with it (or be `application/octet-stream`). Documents (PDF, PNG, JPEG, WebP, TXT, MD, DOCX, PPTX, XLSX) up to 100 MB, recordings (MP4, WebM, MP3, M4A, WAV) up to 2 GB; a file is stored and served with its type's canonical MIME type, never the reported one. `POST …/files` rejects a disallowed type (415) or an over-limit size (413) before creating anything. Errors the web translates carry a stable `code`, created by `fileError()` in `file-errors.ts`: `fileTooLarge` 413, `unsupportedType` 415, `typeMismatch` 422, `uploadIncomplete` 409, `forbidden` 403; 404 never has a code. `AbandonedUploadsSweeper` (`@Interval`, every 10 minutes) calls `removeAbandonedUploads()`: pending rows older than 24 hours are deleted first (far above any realistic upload: storage checks a POST policy's expiry when the request arrives, so a slow 2 GB upload can stream for hours after it), 500 per run, in one `DELETE … RETURNING` guarded by `upload_status = 'pending'` with `SKIP LOCKED` (safe against a late `complete` and several instances), then their upload object and everything under `meetings/{m}/files/{fileId}/`.
- Unit tests sit next to the code as `*.spec.ts` and mock their dependencies. E2E tests are in `test/` and run against the real database from `DATABASE_URL` and the S3 server from `S3_*` (`npm run db:up` + migrations); they must clean up the rows they create, and the objects (`StorageService.deletePrefix('meetings/{id}/')`, before deleting the meeting). S3 unit tests mock the client with `aws-sdk-client-mock`.
- `scripts/setup-storage.ts` — idempotent Garage setup (layout, key, bucket, CORS), run by Node directly through type stripping (keep it free of TS-only syntax). It fails fast on a wrong `GARAGE_ADMIN_TOKEN` and on a changed `S3_SECRET_ACCESS_KEY` (Garage never re-imports a key id, so a new secret needs a new id). The key gets bucket `owner` access only so it can set CORS; production should configure the bucket with a separate admin key.
- `.lintstagedrc.json` — pre-commit tasks for staged `src/`, `test/` and `scripts/` files: Oxlint, then `vitest related` (see "Git hooks" in the root `CLAUDE.md`).
- New features go into separate modules (`src/<feature>/<feature>.module.ts`); generate them with `npx nest g module|controller|service <name>` from this folder.

## Commands

```bash
npm run dev -w api         # nest start --watch, http://localhost:4000
npm run build -w api       # into dist/
npm run start:prod -w api
npm run lint -w api        # Oxlint (src, test, scripts)
npm run typecheck -w api
npm run test -w api        # Vitest
npm run test:e2e -w api         # needs Postgres + Garage running (db:up) and migrated
npm run storage:setup -w api    # create the Garage layout, key, bucket and CORS (db:up runs it)
npm run prisma:generate -w api  # regenerate the client (also runs on npm install)
npm run prisma:migrate -w api   # create + apply a migration after a schema change (dev)
npm run prisma:deploy -w api    # apply pending migrations (same as root db:migrate)
npm run prisma:studio -w api    # browse the data
```

## Notes

- The `@nestjs/observe` telemetry and `@nestjs/mau` from the template were removed on purpose — do not bring them back unless asked.
- Before adding a third-party library, check whether Nest has a first-party package for it (list in `AGENTS.md`). For video meetings, `@nestjs/websockets` (WebRTC signaling) and `@nestjs/config` are especially relevant.
- Cover changed behavior with focused unit tests; add e2e tests only when the task requires them.
- The DB cascade from `Meeting` does not remove stored objects: a future meeting deletion must call `MeetingFilesService.deleteAllForMeeting(id)` first and delete the meeting only if it succeeded.

## Files upload

Use this research for it: @../../docs/research-meeting-files.md
