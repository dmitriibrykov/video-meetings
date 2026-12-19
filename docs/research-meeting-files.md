# Research: Meeting files — technical implementation

**Plan:** [docs/plan-meeting-files.md](plan-meeting-files.md)
**PRD:** [docs/prd-meeting-files.md](prd-meeting-files.md)
**Date:** 2026-12-16

This document looks at how to build each phase of the plan, given the current code (`apps/api`: NestJS 12 ESM + Prisma 7 + Zod; `apps/web`: Next 16 with Cache Components, a DAL and the token in an httpOnly cookie). For each decision it gives a recommendation, the alternatives and the reasons. Section 11 lists the changes this research suggests for the plan.

---

## 0. Summary of recommendations

| Topic                          | Recommendation                                                                                                                                                                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local S3 server                | **Garage v2.3 (`dxflrs/garage:v2.3.0`) instead of MinIO.** Official MinIO community images can no longer be pulled (checked on 2026-12-16). The code uses only the standard S3 API, so the provider can be swapped.                                                                  |
| S3 SDK                         | `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@aws-sdk/s3-request-presigner`, with `forcePathStyle: true` and `requestChecksumCalculation/responseChecksumValidation: 'WHEN_REQUIRED'`. One client for the internal endpoint and one for signing against the public endpoint. |
| Upload                         | **Presigned POST (POST policy) from Phase 1**, not presigned PUT. The policy fixes the exact `key`, the `Content-Type` and `content-length-range` set to the declared size. The browser sends it with an XHR `FormData` request, which gives upload progress.                        |
| Type detection                 | `file-type` (ESM) + `@tokenizer/s3` (ranged reads, so the object is never downloaded whole). A UTF-8 heuristic for TXT/MD, which have no magic bytes.                                                                                                                                |
| File size column               | **`BigInt`.** 2 GB = 2 147 483 648 is larger than a Postgres `int4`. Turn it into a `number` in API responses, because `JSON.stringify` cannot serialize a `BigInt`.                                                                                                                 |
| Background jobs                | **The `meeting_files` row is the job.** Workers claim rows with a lease (`UPDATE … FOR UPDATE SKIP LOCKED`), a poller runs through `@nestjs/schedule`, and a job starts right away after `complete`. No Redis and no pg-boss for now.                                                |
| Image previews                 | `sharp` (prebuilt binaries, nothing to install on the system): `rotate()` → `resize(960, inside)` → WebP.                                                                                                                                                                            |
| PDF previews                   | `pdftoppm` (poppler-utils) as a child process with a timeout. Fallback option: `pdfjs-dist` + `@napi-rs/canvas` in a `worker_thread`.                                                                                                                                                |
| Video posters                  | `ffmpeg` as a child process (no `fluent-ffmpeg`, which is deprecated). It reads the **presigned URL** directly with HTTP ranges, so a 2 GB file is never downloaded.                                                                                                                 |
| Download / playback in the web | **A Route Handler that redirects (302) to a fresh presigned URL.** It works as a plain `<a href>` or `<video src>`, and the token stays on the server. Thumbnails use presigned URLs embedded in the list response.                                                                  |
| Error codes                    | The api returns `{ code }` with a stable string (`fileTooLarge`, `unsupportedType`, `typeMismatch`, …). The web translates it through its `errors` namespace, the same way the existing forms do.                                                                                    |

---

## 1. Object storage: which server to use locally

### Finding: MinIO is no longer a practical default

- MinIO's community edition went into maintenance mode in 2025 and its repository was archived in 2026. Prebuilt community images were withdrawn ([TT Lab timeline](https://ttlab.hopto.org/blog/2026-07-17-minio-archived-garage-seaweedfs-ceph-rgw?lang=en), [elest.io](https://blog.elest.io/minio-is-in-maintenance-mode-your-guide-to-s3-compatible-storage-alternatives/), [michelangelo issue #672](https://github.com/michelangelo-ai/michelangelo/issues/672)).
- Checked from this machine on 2026-12-16 with `docker manifest inspect`: `minio/minio:latest`, `minio/mc:latest` and `quay.io/minio/minio:latest` are **not available**. `dxflrs/garage:v2.3.0` and `chrislusf/seaweedfs:latest` **are available**.
- Third-party mirrors (e.g. `vxcontrol/minio`) exist, but they will never receive security fixes, and putting an unknown publisher's image into the project's compose file is a supply-chain risk.

### Options

| Option                    | License    | Browser POST policy                                                                                                          | Bucket CORS                                                     | Setup complexity                                                        | Verdict                                        |
| ------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| **Garage v2.3**           | AGPL-3.0   | **Yes**: `post_object.rs` checks `content-length-range` and `eq`/`starts-with` on `$key` and `$Content-Type`, and the expiry | **Yes**: `PutBucketCors` / `GetBucketCors` / `DeleteBucketCors` | Medium: needs a one-time cluster layout, a key and a bucket (admin API) | **Recommended**                                |
| SeaweedFS                 | Apache-2.0 | Not confirmed                                                                                                                | Yes (global + per bucket)                                       | Low: one container, static identities                                   | Fallback if Garage fails the spike             |
| RustFS                    | Apache-2.0 | Unclear: presigned POST is not listed in its S3 protocol docs ([docs](https://docs.rustfs.com/administration/protocols/s3))  | Yes                                                             | Low                                                                     | Too young (alpha)                              |
| MinIO via a pinned mirror | AGPL-3.0   | Yes                                                                                                                          | Yes                                                             | Lowest                                                                  | Not recommended: no patches, unknown publisher |

AGPL does not matter here: Garage runs as a separate service, and it is never linked into the app.

**Garage details relevant to us** (read from the `garage_api_s3` 2.3.0 source):

- POST Object rejects form fields that the policy does not mention. Every field we send has to appear in the policy's `Conditions`; `createPresignedPost` adds the bucket, key and `X-Amz-*` fields itself.
- The `Content-Type` checked by the policy is the **form field** `Content-Type`, not the header of the file part. Send it as a form field.
- `GetObject` supports `response-content-disposition` / `response-content-type` overrides on signed requests, **but only on full (non-Range) responses**. Range responses (206) have no overrides. Consequences:
  - Downloads (a full GET) get `Content-Disposition` with the original file name. ✔
  - Video and audio playback (Range) uses the object's **stored** `Content-Type`. So the upload must store the right MIME type, which the policy's `eq $Content-Type` guarantees. ✔
- Range requests are supported (`206` + `Content-Range`). Multi-range requests are not, but browsers' media elements send single ranges. ✔

### Phase 1, day 1: a storage spike (about an hour)

Before writing the module, check these against the chosen server with a small script:

1. Presigned POST of a 5 MB file with `content-length-range [N, N]` succeeds. A file 1 byte larger is rejected with `EntityTooLarge` (or a 400 with the policy error).
2. A browser POST from `http://localhost:3000` passes the CORS preflight (`OPTIONS`). Garage's `cors.rs` does not handle OPTIONS itself, so check that preflight responses follow the bucket rules.
3. A presigned GET with `ResponseContentDisposition` returns that header. A `Range: bytes=0-99` request returns 206.
4. `HeadObject` returns `ContentLength` and `ContentType`.

If Garage fails any of them, switch to SeaweedFS. The application code does not change, only `docker-compose.yml` and the setup script.

### Local setup with Garage

```yaml
# docker-compose.yml (sketch)
garage:
  image: dxflrs/garage:v2.3.0
  container_name: video-meetings-garage
  restart: unless-stopped
  ports:
    - '${S3_PORT:-3900}:3900' # S3 API
    - '${GARAGE_ADMIN_PORT:-3903}:3903' # admin API (setup script only)
  volumes:
    - ./docker/garage/garage.toml:/etc/garage.toml:ro
    - garage-meta:/var/lib/garage/meta
    - garage-data:/var/lib/garage/data
  environment:
    GARAGE_RPC_SECRET: ${GARAGE_RPC_SECRET}
    GARAGE_ADMIN_TOKEN: ${GARAGE_ADMIN_TOKEN}
```

`garage.toml`: `replication_factor = 1`, `db_engine = "sqlite"`, `[s3_api] s3_region = "garage"`, `api_bind_addr = "[::]:3900"`, `[admin] api_bind_addr = "[::]:3903"`.

The `dxflrs/garage` image contains only the binary, with no shell, so it cannot run an init script inside itself. Instead, add an **idempotent Node script** `apps/api/scripts/setup-storage.ts`. Node 22.18+ runs `.ts` files directly through type stripping; this machine has Node 22.23. The script:

1. waits for the admin API (`GET /health`);
2. if the layout is empty, assigns the single node (zone `dc1`, capacity 1 GB) and applies the layout;
3. imports the access key with the fixed `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` from `.env` (admin API `ImportKey`), so the values stay stable across restarts;
4. creates the bucket and gives the key read, write and owner access;
5. calls `PutBucketCors` through `@aws-sdk/client-s3`. This part works with any S3 server:

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["GET", "HEAD", "POST"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

Hook it into the root scripts, e.g. `"db:up": "docker compose up -d --wait postgres garage && npm run storage:setup -w api"`. Garage has no `healthcheck` command in its image, so `--wait` needs a healthcheck based on the binary itself (`/garage status`) or must be skipped for that service; the script then waits for the admin API on its own.

Only `POST` (upload) needs CORS. `<a>`, `<img>`, `<video>` and `<audio>` load cross-origin resources without CORS unless they have a `crossorigin` attribute, so do not add one.

### The storage origin as a security boundary

Serve objects from a **different origin** than the web app (`localhost:3900` vs `localhost:3000`, and a separate domain in production), and never proxy them under the app's origin. If a crafted file is ever rendered by the browser (an SVG, or HTML sniffed out of a "text" file), it cannot read the app's cookies or call Server Actions. Also sign `ResponseContentType` for downloads (see §4), and never allow `text/html` or `image/svg+xml`. The PRD's allowlist already excludes them.

---

## 2. S3 client in NestJS (`StorageModule`)

```ts
// storage.service.ts (sketch)
const common = {
  region: env.S3_REGION, // "garage" for Garage, "us-east-1" for most others
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  forcePathStyle: true, // http://host:3900/bucket/key, no bucket subdomains locally
  // SDK v3 >= 3.729 adds CRC32 checksums by default. Presigned URLs then carry
  // x-amz-checksum-crc32 / x-amz-sdk-checksum-algorithm, which breaks browser uploads and many
  // non-AWS servers (SignatureDoesNotMatch).
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
} as const;

this.internal = new S3Client({ ...common, endpoint: env.S3_ENDPOINT }); // HEAD, GET, DELETE
this.signer = new S3Client({ ...common, endpoint: env.S3_PUBLIC_ENDPOINT }); // presigning only
```

**Why two clients:** a SigV4 signature covers the `Host` header. A URL signed for `http://garage:3900` (a Docker-internal name) does not work in the browser. Locally both endpoints are `http://localhost:3900`, because the api runs on the host. They differ when the api runs in a container or behind a CDN or proxy. Signing needs no network call, so the "public" client never talks to the server.

After the checksum change, still verify the result: a presigned URL must not contain `x-amz-checksum-crc32`. There are reports that some operations ignore `WHEN_REQUIRED` ([Fly.io](https://community.fly.io/t/signaturedoesnotmatch-when-using-pre-signed-url-with-aws-sdk/23549), [Railway](https://station.railway.com/questions/internal-server-error-uploading-to-a-buc-1560e040), [Discourse](https://meta.discourse.org/t/cant-rebuild-due-to-aws-sdk-gem-bump-and-new-aws-data-integrity-protections/354217/30)). Add a unit test that checks this on a generated URL.

`StorageService` API:

| Method                                                                     | S3 call                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `presignUpload({ key, contentType, size, expiresIn })` → `{ url, fields }` | `createPresignedPost` (§3)                                         |
| `presignDownload(key, { fileName, contentType, inline, expiresIn })`       | `getSignedUrl(GetObjectCommand)` with `ResponseContentDisposition` |
| `head(key)` → `{ size, contentType } \| null`                              | `HeadObject` (a `NotFound` error becomes `null`)                   |
| `tokenizer(key)`                                                           | `makeChunkedTokenizerFromS3` (§5)                                  |
| `getStream(key)`                                                           | `GetObject` → `Body` as a Node `Readable`                          |
| `put(key, body, contentType)`                                              | `PutObject` (previews)                                             |
| `delete(keys[])`                                                           | `DeleteObjects` (batches of 1000; ignores missing keys)            |
| `deletePrefix(prefix)`                                                     | `ListObjectsV2` + `DeleteObjects` (meeting deletion)               |

**Key layout:** `meetings/{meetingId}/uploads/{fileId}` (where the browser uploads), `meetings/{meetingId}/files/{fileId}/{checkId}` (the final copy; one key per `complete` attempt since Phase 3, so a concurrent `complete` cannot overwrite a checked copy, and the row's `storageKey` names the winner) and `meetings/{meetingId}/previews/{fileId}.webp`. A presigned POST can be reused until it expires, so `complete` copies the upload to the final key (`CopyObject`) and deletes the upload object: re-posting afterwards only touches the upload key, never a file that was already checked and served. Decided in the Phase 1 review. Never put the user's file name in a key, which avoids path tricks and encoding problems. The meeting prefix lets the future meeting deletion remove everything with `deletePrefix('meetings/{id}/')`.

**Environment variables** (Zod schema in `src/config/env.ts` and `.env.example`):

```
S3_ENDPOINT=http://localhost:3900          # used by the api
S3_PUBLIC_ENDPOINT=http://localhost:3900   # host that browsers reach; used only for signing
S3_REGION=garage
S3_BUCKET=meeting-files
S3_ACCESS_KEY_ID=GK...                     # Garage key ids start with GK
S3_SECRET_ACCESS_KEY=...
WEB_ORIGIN=http://localhost:3000           # CORS rule (setup script)
GARAGE_RPC_SECRET=...                      # docker-compose only (32 bytes hex)
GARAGE_ADMIN_TOKEN=...                     # docker-compose + setup script only
FFMPEG_PATH=ffmpeg                         # optional, Phase 5
PDFTOPPM_PATH=pdftoppm                     # optional, Phase 5
```

---

## 3. Upload flow (Phases 1–4)

### Why presigned POST rather than presigned PUT, from the start

- A presigned **PUT** cannot cap the size in a way the browser cannot bypass. `ContentLength` can be signed, but SDK support for that is inconsistent, and many servers ignore it. A **POST policy** checks `content-length-range` on the server while the bytes arrive (Garage's `StreamLimiter` stops the upload as soon as it goes over).
- The plan uses PUT in Phase 1 and moves to a POST policy in Phase 3. That would mean rewriting the client upload code from Phase 2. Doing POST from Phase 1 costs nothing extra, and the browser gets upload progress with XHR either way.
- Size limit trick: sign `['content-length-range', size, size]` with the **exact declared size**, not only `[1, limit]`. Then the bytes stored are exactly the bytes the api validated against the limit.

```ts
const { url, fields } = await createPresignedPost(this.signer, {
  Bucket: env.S3_BUCKET,
  Key: key,
  Conditions: [
    ['eq', '$key', key],
    ['eq', '$Content-Type', mimeType],
    ['content-length-range', size, size],
  ],
  Fields: { 'Content-Type': mimeType },
  Expires: kind === 'recording' ? 3600 : 900, // seconds
});
```

**Expiry:** S3 checks the policy expiry when the request starts, but measure this on the chosen server during the spike. A 2 GB recording on a slow connection can take longer than 15 minutes, so give recordings an hour.

**One request, 2 GB:** a single POST up to 5 GB is valid S3. It cannot be resumed after a network drop. Multipart upload with presigned part URLs (resumable, parallel parts) would need a different way to enforce the size: check the parts' total before `CompleteMultipartUpload`. That is a reasonable later improvement and outside this plan.

### Sequence

```
Browser (client panel)        Next (Server Actions)            api                          S3
  pick file ──────────────▶ startUpload(name,size,type) ─▶ POST /meetings/:id/files
                                                          visible? kind/size/type allowlist
                                                          INSERT meeting_files (pending)
                                                          createPresignedPost
                             ◀──── { fileId, url, fields } ◀─┘
  XHR POST FormData(fields…, file LAST) ─────────────────────────────────────────────────▶ policy check
  upload.onprogress → progress bar                                                       ◀ 204
  ──────────────────────▶ completeUpload(fileId) ───────▶ POST …/files/:fileId/complete
                                                          HEAD upload key (size == declared?)
                                                          CopyObject → final key, delete upload key
                                                          detect type from bytes (§5)
                                                          ok → status=uploaded, kick preview job
                                                          bad → delete object+row, 422 {code}
                             ◀──── ok / { code } ◀────────┘
  router.refresh() / refresh()
```

Details:

- **`POST /meetings/:id/files`** body (Zod): `{ name: string(1..255), size: int > 0, mimeType: string }`. The api chooses `kind` from the declared MIME type and extension, then checks the limit for that kind. Phase 1 can skip the allowlist (the plan says "no type checking yet"), but keep the same request shape.
- The **`file` field must be the last** in the `FormData`; S3 ignores fields after it.
- **`complete` must be idempotent**: `updateMany({ where: { id, uploadStatus: 'pending' }, data: { uploadStatus: 'uploaded', … } })`. A second call, or a retry after a timeout, sees `count === 0` and returns the current state.
- **Abort**: keep the `XMLHttpRequest` in a ref, add a "Cancel" button that calls `xhr.abort()`, and let the abandoned-upload sweeper (§6) remove the row.
- Progress for 500 MB+: throttle state updates to animation frames or about every 100 ms, so React does not re-render for every progress event.

### Web side: Server Actions

Server Actions only send small JSON, so the 1 MB `bodySizeLimit` never matters. File bytes never pass through Next.

```ts
// src/app/[lang]/meetings/[id]/_files/actions.ts
'use server';
export async function startUpload(
  locale: unknown,
  meetingId: string,
  meta: { name: string; size: number; type: string },
): Promise<
  { fileId: string; url: string; fields: Record<string, string> } | { error: FilesErrorCode }
>;
export async function completeUpload(
  locale: unknown,
  meetingId: string,
  fileId: string,
): Promise<{ ok: true } | { error: FilesErrorCode }>; // calls refresh() on success
export async function deleteFile(
  locale: unknown,
  meetingId: string,
  fileId: string,
): Promise<{ ok: true } | { error: FilesErrorCode }>;
```

These follow the existing conventions: validate the bound `locale` with `hasLocale`, call `apiFetch(path, init, locale)`, and return **error codes** that the client translates, because Server Actions cannot translate. Validate `meetingId` and `fileId` as UUIDs before calling the api. The presigned POST `fields` contain a policy and a signature, not the user's access token, so returning them to the client is safe.

The client must not use `fetch()` to upload: it has no upload progress events in browsers yet (streaming request bodies need `duplex: 'half'` and are not supported everywhere). Use `XMLHttpRequest` with `upload.onprogress`.

---

## 4. Download, preview and playback without exposing the token

### Recommendation: a Route Handler that redirects, for downloads and media

```
src/app/[lang]/meetings/[id]/files/[fileId]/download/route.ts   → 302 to presigned GET (attachment)
src/app/[lang]/meetings/[id]/files/[fileId]/media/route.ts      → 302 to presigned GET (inline, for <video>/<audio>)
```

```ts
export async function GET(
  _req: Request,
  ctx: RouteContext<'/[lang]/meetings/[id]/files/[fileId]/download'>,
) {
  const { lang, id, fileId } = await ctx.params;
  const res = await apiFetch(`/meetings/${id}/files/${fileId}/download`, {}, lang); // redirects to sign-in on 401
  if (!res || res.status === 404) return new Response(null, { status: 404 });
  const { url } = (await res.json()) as { url: string };
  return new Response(null, {
    status: 302,
    headers: {
      Location: url,
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
```

Why this beats "a Server Action returns a URL, then the client navigates":

- It is a normal **link**. `<a href download>` works with Tab and Enter, middle-click, "copy link" and screen readers, which helps the keyboard criterion in Phase 4. No client JS is needed.
- Every click gets a **fresh** signed URL. Nothing in the HTML can expire before the user clicks.
- `<video src="/en/meetings/…/media">` follows the 302 once and then sends its `Range` requests to the presigned URL. Seeking works because Garage and S3 answer with 206.
- The path is under `[lang]`, so `src/proxy.ts` already sends signed-out users to sign-in. The DAL check runs in the handler, and the locale is available for the redirect.
- The token stays in the httpOnly cookie. Neither the HTML nor the URL contains it, only a short-lived S3 signature.

**Thumbnails:** put presigned preview URLs directly in the list response (`previewUrl`, about 1 hour). One `<img>` per row through a redirect handler would cost a Next request and an api call each. The meeting page is dynamic (not cached), so the URLs are always fresh on render.

**As built (Phase 6):** playback does not use a redirecting `media` route. The player fetches the URL as JSON from `files/[fileId]/playback/route.ts` and sets it as `src`, so it can ask for a new one and restore the position when it expires (a redirect would leave the element on the expired URL). Thumbnails come from a separate 160 px rendition (`thumbnailUrl`), and preview URLs are signed for fixed 15-minute windows with `Cache-Control`, so the list's auto-refresh while previews are pending reuses cached images.

**Presign TTLs:** download 5 minutes; media 4 hours, because a long recording is played and sought for a long time after the first redirect. If the URL expires during playback, the media element fires `error`. The player can then reset `src` to the handler path and restore `currentTime`. Previews 1 hour.

**`Content-Disposition` with non-ASCII names** (Russian file names are expected):

```
attachment; filename="Otchet.pdf"; filename*=UTF-8''%D0%9E%D1%82%D1%87%D1%91%D1%82.pdf
```

Use RFC 6266 / 5987: an ASCII fallback with `"` and `\` removed or escaped, plus `filename*` encoded with `encodeURIComponent` (and also `'()*` encoded). Either use the `content-disposition` package or a small tested helper. Also sign `ResponseContentType` with the MIME type stored in the DB.

**After deletion:** the handler calls the api, the api returns 404 for the deleted row, and the handler returns 404. A URL signed before the deletion stops working too, because the object is gone. This meets the "404 links" criterion.

---

## 5. Type detection from content (Phase 3)

**Library:** [`file-type`](https://www.npmjs.com/package/file-type) (ESM-only, which suits the api) together with [`@tokenizer/s3`](https://github.com/Borewit/tokenizer-s3):

```ts
import { fileTypeFromTokenizer } from 'file-type';
import { makeChunkedTokenizerFromS3 } from '@tokenizer/s3';

const tokenizer = await makeChunkedTokenizerFromS3(this.internal, { Bucket, Key });
const detected = await fileTypeFromTokenizer(tokenizer); // { ext, mime } | undefined
```

The chunked tokenizer reads with **ranged GETs** and can seek, which matters for Office files: `file-type` tells DOCX, PPTX and XLSX apart by reading entries inside the ZIP, so the first 4 KB are not enough. Only the bytes the detector needs are fetched. The API names changed between versions (`makeTokenizer` before, `makeChunkedTokenizerFromS3` now), so check the README of the installed version.

**Allowlist mapping** (`src/meeting-files/file-kinds.ts`, the single source of truth; the web gets a copy for client checks in Phase 4):

| Kind      | Declared ext        | Accept if the detected `mime` is                               | Notes                                                                                                                                                                                 |
| --------- | ------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| document  | pdf                 | `application/pdf`                                              | A corrupted PDF with a valid `%PDF-` header passes. That is intended: it is accepted, then its preview is `failed`.                                                                   |
| document  | png, jpg/jpeg, webp | `image/png`, `image/jpeg`, `image/webp`                        |                                                                                                                                                                                       |
| document  | docx, pptx, xlsx    | the matching `application/vnd.openxmlformats-officedocument.*` |                                                                                                                                                                                       |
| document  | txt, md             | `undefined` **and** the text check passes                      | No magic bytes. Read the first 64 KB with `TextDecoder('utf-8', { fatal: true })` (`stream: true` so a multi-byte character cut at the end is not an error), and reject any NUL byte. |
| recording | mp4, m4a            | `video/mp4`, `audio/mp4`, `audio/x-m4a`                        | One container family: the `ftyp` brand often doesn't tell audio from video, so accept the family and keep the kind from the extension.                                                |
| recording | webm                | `video/webm`                                                   |                                                                                                                                                                                       |
| recording | mp3                 | `audio/mpeg`                                                   | With or without ID3.                                                                                                                                                                  |
| recording | wav                 | `audio/wav` / `audio/vnd.wave`                                 |                                                                                                                                                                                       |

Rules:

1. At **request** time, choose `kind` from the extension and declared MIME, and reject at once on an unknown type or `size > limit(kind)`. This gives a fast failure before any bytes are sent.
2. At **complete** time, after the copy to the final key (§2), run the checks on the **final** key: `HEAD` → `ContentLength === declared size` (always true under the exact-size policy; this is a safeguard). Then detect the type → it must be on the allowlist **and** in the same family as the declared extension. Otherwise delete the object and the row and return `422 { code: 'typeMismatch' | 'unsupportedType' }`. A renamed `.exe` is detected as `application/x-msdownload` → `unsupportedType`.
3. Store the **detected** MIME type (normalized, e.g. `audio/mp4` for m4a) as `mimeType`. This is what downloads use for `ResponseContentType`.

**Error contract** (stable codes, documented in `apps/api/CLAUDE.md` and mirrored as a TypeScript union in web):

| HTTP | `code`             | When                                                             |
| ---- | ------------------ | ---------------------------------------------------------------- |
| 400  | `invalidInput`     | Zod validation failed                                            |
| 413  | `fileTooLarge`     | declared size > limit for the kind                               |
| 415  | `unsupportedType`  | extension/MIME not allowed, or detected type not allowed         |
| 422  | `typeMismatch`     | content does not match the declared extension                    |
| 409  | `uploadIncomplete` | `complete` called but the object is missing or its size is wrong |
| 403  | `forbidden`        | delete by a participant who is not the uploader or the owner     |
| 404  | —                  | meeting not visible, file missing, or the file is not `uploaded` |

Throw them as `HttpException(status, { code })` from a small helper, so Nest's default filter returns `{ code, … }`. No custom filter is needed.

---

## 6. Data model and cleanup (Phases 1, 3)

```prisma
enum MeetingFileKind {
  document
  recording
  @@map("meeting_file_kind")
}

enum UploadStatus {
  pending
  uploaded
  @@map("upload_status")
}

enum PreviewState {
  pending
  ready
  failed
  unsupported
  @@map("preview_state")
}

model MeetingFile {
  id           String          @id @default(uuid()) @db.Uuid
  meetingId    String          @map("meeting_id") @db.Uuid
  meeting      Meeting         @relation(fields: [meetingId], references: [id], onDelete: Cascade)
  uploaderId   String          @map("uploader_id") @db.Uuid
  uploader     User            @relation(fields: [uploaderId], references: [id], onDelete: Restrict)
  originalName String          @map("original_name")
  mimeType     String          @map("mime_type")
  size         BigInt                                  // 2 GB does not fit in int4
  storageKey   String          @unique @map("storage_key")
  kind         MeetingFileKind
  uploadStatus UploadStatus    @default(pending) @map("upload_status")
  uploadedAt   DateTime?       @map("uploaded_at")
  previewState PreviewState    @default(pending) @map("preview_state")
  previewKey   String?         @map("preview_key")
  previewAttempts  Int         @default(0) @map("preview_attempts")
  previewLeaseUntil DateTime?  @map("preview_lease_until")
  createdAt    DateTime        @default(now()) @map("created_at")
  updatedAt    DateTime        @updatedAt @map("updated_at")

  @@index([meetingId, uploadStatus, createdAt])
  @@index([uploadStatus, createdAt])   // abandoned-upload sweeper
  @@index([previewState, previewLeaseUntil])
  @@map("meeting_files")
}
```

Notes:

- **`BigInt`**: Prisma returns a JS `bigint`. Map it to `Number(size)` in a response mapper (`toFileDto`). The largest size, 2³¹, is well inside `Number.MAX_SAFE_INTEGER`. Without the mapper, Nest's JSON serialization fails with `TypeError: Do not know how to serialize a BigInt`.
- **Phase 1 already adds the preview columns**, so Phase 5 does not need a migration that touches every row. Rows created before Phase 5 keep `pending`, and the Phase 5 worker picks them up.
- **Uploader is a `User`, participants are emails**: `uploaderId` comes from `@CurrentUser()`, and the list joins `uploader: { select: { email: true } }`. `onDelete: Restrict` on the uploader: user deletion does not exist, and a cascade would remove DB rows while leaving their objects in storage.
- **The DB cascade does not delete objects.** `onDelete: Cascade` from `Meeting` removes the rows, but S3 knows nothing about it. The future meeting deletion must call `MeetingFilesService.deleteAllForMeeting(meetingId)` first, which runs `storage.deletePrefix('meetings/{id}/')`, and then delete the meeting.
- **Visibility**: export `MeetingsService` from `MeetingsModule` and reuse `findOneForUser()`. It already returns 404 for missing, foreign and non-UUID ids. Validate `fileId` with `z.uuid()` in the same way, and query files with `where: { id: fileId, meetingId, uploadStatus: 'uploaded' }`.
- **Delete order**: delete the row first, so links return 404 at once, then the objects (file + preview). An object left behind after a storage error is unreachable. Log it, and optionally have a sweeper compare prefixes later. The opposite order can leave a row that points to nothing.
- **Delete permissions**: `findOneForUser` (404 for outsiders) → `file.uploaderId === user.id || meeting.ownerId === user.id`, otherwise 403. Return `canDelete` in each list item, so the web can hide the button without repeating the rule.

**Abandoned uploads** (Phase 3): an `@Interval` job (`@nestjs/schedule`, first-party) every 10 minutes:

```ts
const stale = await prisma.meetingFile.findMany({
  where: {
    uploadStatus: 'pending',
    // 24 h, not presignTtlMax + 15 min: the policy expiry is checked when the POST arrives, so a
    // slow 2 GB upload can stream for hours after it (changed in the Phase 3 review).
    createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
  },
  select: { id: true, storageKey: true },
  take: 500,
});
await storage.delete(stale.map((f) => f.storageKey)); // object may not exist: fine
await prisma.meetingFile.deleteMany({
  where: { id: { in: stale.map((f) => f.id) }, uploadStatus: 'pending' },
});
```

The second `uploadStatus: 'pending'` guard keeps the job safe against a `complete` that runs at the same moment, and with several api instances.

---

## 7. Background preview jobs (Phase 5)

### Options

| Option                                                                                | Pros                                                                                                                           | Cons                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Row-as-job**: lease columns on `meeting_files` + `SKIP LOCKED` + `@nestjs/schedule` | No new infrastructure; the state the UI shows _is_ the job state; survives restarts; safe with several instances; easy to test | Retries, backoff and concurrency are written by hand (about 100 lines)                                                                              |
| pg-boss 10 (Postgres)                                                                 | Retries, backoff and scheduling built in; same database                                                                        | Its own schema and tables; job state duplicates `previewState`; another dependency (Node ≥ 22.12 OK) ([pg-boss](https://github.com/timgit/pg-boss)) |
| BullMQ (Redis)                                                                        | Mature, has a dashboard, `@nestjs/bullmq`                                                                                      | Adds Redis to compose, env and docs just for previews                                                                                               |
| Fire-and-forget `setImmediate` only                                                   | Trivial                                                                                                                        | A restart leaves rows `pending` forever, which the PRD forbids                                                                                      |

**Recommendation: row-as-job.** The PRD asks for exactly one durable state machine per file, and that is already the row. Move to pg-boss if more kinds of job appear (transcription, emails).

### Design

```sql
-- claim up to $n jobs atomically (Prisma $queryRaw)
UPDATE meeting_files SET
  preview_lease_until = now() + interval '2 minutes',
  preview_attempts    = preview_attempts + 1
WHERE id IN (
  SELECT id FROM meeting_files
  WHERE upload_status = 'uploaded' AND preview_state = 'pending'
    AND (preview_lease_until IS NULL OR preview_lease_until < now())
  ORDER BY uploaded_at
  LIMIT $n
  FOR UPDATE SKIP LOCKED
)
RETURNING id, meeting_id, storage_key, mime_type, kind, preview_attempts;
```

- `PreviewWorker` (in `src/meeting-files/previews/`):
  - `kick()`: called after a successful `complete` with `void this.worker.kick().catch(log)`. Oxlint has `no-floating-promises` on, so the promise must be explicitly discarded. It claims jobs if a slot is free.
  - `@Interval(10_000) poll()`: the same claim. It also **recovers after a restart**: a job that was running when the process died has an expired lease after 2 minutes and is claimed again.
  - `onApplicationBootstrap()`: run one `poll()`.
  - Concurrency: 2 jobs per process (a simple counter). ffmpeg and pdftoppm are CPU-heavy.
  - After `preview_attempts >= 3`, set `failed`. Each job has a **60 s timeout** (`AbortController` → the child process gets `SIGKILL`).
  - Only transient errors (storage, network, the timeout) are retried, after a 10 s delay. An error from reading the content (sharp, pdftoppm or ffmpeg rejecting the file, a missing tool) is `failed` at once: a retry would fail the same way, and the corrupted-PDF criterion would otherwise wait for every attempt (decided in Phase 5).
  - The final write is conditional: `updateMany({ where: { id, previewState: 'pending' }, data: { previewState, previewKey, previewLeaseUntil: null } })`. If the file was deleted during processing, the update matches nothing, and the worker deletes the preview object it just uploaded.
- Turn on `app.enableShutdownHooks()` in `main.ts`. On shutdown, stop claiming new jobs; running ones are recovered through the lease.
- The "within 60 s" criterion: a job starts immediately through `kick()`, and the poll interval (10 s) is only a fallback.

### Generators

```ts
type PreviewResult = { state: 'ready'; body: Buffer } | { state: 'unsupported' };
```

| Input                               | Pipeline                                                                                                                                                                                                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PNG / JPEG / WebP                   | Stream to a temp file (as for PDFs, so a decoding error is told apart from a download error) → `sharp(path, { limitInputPixels: 50e6 })` (stops decompression bombs) → `.rotate()` (EXIF) → `.resize(960, 960, { fit: 'inside', withoutEnlargement: true })` → `.webp({ quality: 80 })` |
| PDF                                 | Stream to a temp file (`fs.mkdtemp(os.tmpdir())`) → `pdftoppm -f 1 -l 1 -singlefile -png -scale-to 960 in.pdf out` → sharp → WebP. Remove the temp dir in `finally`.                                                                                                                    |
| MP4 / WebM                          | `ffmpeg -hide_banner -loglevel error -ss 1 -i <presigned GET, internal endpoint> -frames:v 1 -vf "scale='min(960,iw)':-2" -f image2pipe -c:v png pipe:1` → sharp → WebP. If the output is empty (a clip shorter than 1 s), retry with `-ss 0`.                                          |
| MP3/M4A/WAV, DOCX/PPTX/XLSX, TXT/MD | `unsupported`, without spawning anything. A WebM/MP4 without a video track (ffmpeg `-map 0:v:0?` selects nothing) is `unsupported` too.                                                                                                                                                 |

- **ffmpeg reads the presigned URL directly**: its HTTP protocol seeks with Range requests, so it fetches only the headers, the `moov` atom (even at the end of a non-faststart MP4) and a few KB around the frame. It never downloads 2 GB. Put `-ss` before `-i` for a fast input seek.
- **Spawn, not a wrapper library**: `fluent-ffmpeg` is deprecated on npm ([npm](https://npmjs.com/package/fluent-ffmpeg)). A 40-line `runTool(cmd, args, { timeoutMs, maxStdout })` helper around `child_process.spawn` covers both tools: it collects stdout into a Buffer (capped at about 20 MB), keeps the last 4 KB of stderr for logs, and kills the process on timeout or abort. A separate process also isolates the api: a crash or hang on a malicious or corrupted PDF ends as `failed`, and the event loop is not blocked.
- **PDF renderer choice**:
  - `pdftoppm` (poppler-utils): the most established renderer, robust on odd PDFs, a separate process. On macOS: `brew install poppler` (**not installed on this machine**; ffmpeg is, at `/opt/homebrew/bin/ffmpeg`). On Debian: `apt-get install poppler-utils ffmpeg`.
  - The pure npm option, `pdfjs-dist` + `@napi-rs/canvas` (prebuilt binaries), needs no system package ([overview](https://dev.to/imazeo/how-to-generate-pdf-previews-in-nodejs-4iia)). It runs in the api process, though, so it needs a `worker_thread` with `terminate()` on timeout to keep isolation, and it struggles more with fonts and broken files. Choose it if installing system tools is a problem for the team. ffmpeg is a system tool anyway, so poppler adds little.
- **Startup check**: on bootstrap, run `ffmpeg -version` and `pdftoppm -v` once. If one is missing, log a clear error; the jobs that need it end as `failed` (the PRD allows this), and the api does not crash. E2E preview tests use `describe.skipIf(!toolsAvailable)`, and a skip prints which tool is missing.
- **Preview content**: `previews/{fileId}.webp` with `Content-Type: image/webp`. The same image is used as the list thumbnail, in the viewer (PDF first page, large image) and as the `<video poster>`.

---

## 8. Front-end (Phases 2, 4, 6)

**Route layout:**

```
src/app/[lang]/meetings/[id]/
  page.tsx                  # server: static shell + <Suspense>
  _meeting/meeting-details.tsx   # server: getMeeting(id) → notFound() on 404 / bad uuid
  _files/files-panel.tsx         # client: picker, DnD, progress, list, viewer/player
  _files/actions.ts              # startUpload, completeUpload, deleteFile
  _files/file-kinds.ts           # client copy of the allowlist and limits (Phase 4)
  files/[fileId]/download/route.ts
  files/[fileId]/media/route.ts
src/lib/meeting-files.ts         # MeetingFile type, getMeetingFiles(meetingId) via apiFetch
```

- **Cache Components**: the details and the file list read request data through the DAL, so they render inside `<Suspense>` with skeletons. This is the same pattern as `Dashboard`. `notFound()` is called inside the suspended component, and the api's 404 and malformed ids both lead there.
- **List refresh after upload or delete**: call `refresh()` from `next/cache` inside the Server Action (as `createMeeting` does). The server components re-render with the new list. The PRD does not ask for live updates.
- **`pending` previews**: when the list contains a `pending` row, the client panel can call `router.refresh()` every 5 s until no row is `pending` (with a cap, e.g. 2 minutes). This is cheap and makes the "thumbnail within 60 s" experience work without a reload. Optional: the PRD only requires that a reload shows the state.
- **Drag-and-drop + picker** (Phase 4): React Aria, which HeroUI v3 is built on, has `DropZone` and `FileTrigger`. Both are accessible: the drop zone can be reached with the keyboard and has a visually hidden "paste" and file-picker fallback. HeroUI v3.2 does not re-export them, so the web depends on `react-aria-components` directly for these two (decided in Phase 4).
- **Client pre-validation** (Phase 4): reuse the same extension-to-kind map and limits as the api, mirrored in `_files/file-kinds.ts`, as the web Zod schemas mirror the api. Do not create `packages/*` just for this table, unless more shared types appear.
- **Progress and errors announced**: a visually hidden `aria-live="polite"` region updated at milestones (start, every 25 %, done) rather than on every event, so screen readers are not flooded. Errors: `role="alert"`, following the `Alert` convention in `apps/web/CLAUDE.md`. Use a native `<progress>` or HeroUI's `ProgressBar`, which has an accessible name and `aria-valuenow`.
- **Viewer** (Phase 6): a HeroUI `Modal` (focus trap and Escape come from React Aria) with `<img alt={name}>` for images and PDFs; `<video controls preload="metadata" poster={previewUrl} src={mediaHref}>` and `<audio controls preload="metadata" src={mediaHref}>`. Use `preload="metadata"` so that opening the modal does not start downloading a 2 GB file.
- **Size formatting**: `Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 })` for each locale. Dates use next-intl `format.dateTime`. Do not call `new Date()` during render (Cache Components).

---

## 9. Testing strategy

| Level                    | What                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit (api)               | `StorageService` with `aws-sdk-client-mock` (or `vi.fn()` on `send`); presigned URL has no `x-amz-checksum-*`; `file-kinds` mapping; text heuristic; Content-Disposition encoder (ASCII, Cyrillic, quotes); permission matrix; lease/claim logic with a mocked Prisma; worker timeout → `failed`                                                              |
| E2E (api, Postgres + S3) | Follow the existing `test/*.e2e-spec.ts` style: real presigned POST with `fetch(url, { method: 'POST', body: formData })` from Node; SHA-256 round-trip; 101 MB PDF (create sparse test files in a temp dir at runtime, do not commit them); a renamed `.exe` (a tiny fake `MZ` header); deleting checks `HeadObject` → 404; preview states polled up to 60 s |
| Fixtures                 | Generate in the test: PNG through `sharp` (`create: {…}`), a 1-page PDF (a hand-written minimal PDF string), MP4 through `ffmpeg -f lavfi -i testsrc=d=2` (skipped without ffmpeg), MP3 through `ffmpeg -f lavfi -i sine`                                                                                                                                     |
| Cleanup                  | Each e2e test removes its rows **and** objects (`deletePrefix('meetings/{id}/')`), as `apps/api/CLAUDE.md` requires for rows                                                                                                                                                                                                                                  |
| Browser (Playwright MCP) | The checks listed in the plan. For the 500 MB MP4, create the file once with `mkfile`/`dd`, and watch the progress bar with network throttling enabled                                                                                                                                                                                                        |

`npm run test` (unit) must keep running without Docker. E2E tests already need Postgres; now they need the S3 server as well, and preview tests need ffmpeg and poppler. Document this in the "Commands" section of `apps/api/CLAUDE.md`.

---

## 10. New dependencies

| App       | Package                                                                             | Why                                                     |
| --------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| api       | `@aws-sdk/client-s3`, `@aws-sdk/s3-presigned-post`, `@aws-sdk/s3-request-presigner` | S3 operations, POST policy, presigned GET               |
| api       | `file-type`, `@tokenizer/s3`                                                        | Content-based type detection                            |
| api       | `@nestjs/schedule`                                                                  | Sweeper and preview poller (first-party)                |
| api       | `sharp`                                                                             | Image thumbnails, normalization of all previews to WebP |
| api (dev) | `aws-sdk-client-mock`                                                               | Unit tests                                              |
| system    | `ffmpeg`, `poppler-utils` (`pdftoppm`)                                              | Video posters, PDF first page                           |
| web       | `react-aria-components` (HeroUI v3 does not export `DropZone`/`FileTrigger`)        | Drag-and-drop and the file picker (Phase 4)             |

Documentation to update as the phases land: root `CLAUDE.md` (the Garage service, `db:up`/`storage:setup`, S3 env vars, system tools), `apps/api/CLAUDE.md` (the `storage/` and `meeting-files/` modules, error codes, the job design, test requirements), `apps/web/CLAUDE.md` (the meeting route, the file route handlers, the "no direct browser → api" rule extended with "browser → storage only through presigned URLs"), `.env.example`, `README.md` (commands table).

---

## 11. Suggested amendments to the plan

1. **Phase 1 / decisions**: replace "MinIO" with "an S3-compatible server — Garage v2.3 locally (MinIO community images are no longer published)". Add the storage spike (§1) as the first task, and the `setup-storage` script plus the `db:up` change as a task. **This changes a decision recorded in the PRD and the plan, so it needs your confirmation.**
2. **Phase 1**: use **presigned POST with an exact-size `content-length-range`** from the start (the size enforcement moves from Phase 3 to Phase 1). The Phase 2 client is then written once.
3. **Phase 1**: `size` is `BigInt` with a DTO mapper. Add the preview and lease columns in the first migration.
4. **Phase 2**: downloads and playback go through **Route Handlers that redirect (302)**, not a Server Action that returns a URL. Thumbnails use presigned URLs in the list response.
5. **Phase 3**: the error contract (§5) with HTTP statuses and `code`. `canDelete` in list items. The sweeper uses `@nestjs/schedule`.
6. **Phase 5**: the row-as-job design with leases (§7) instead of an unspecified "background job". poppler must be installed locally (`brew install poppler`). Previews are stored as WebP under the meeting prefix.
7. **Meeting deletion (future)**: delete objects by prefix (`meetings/{id}/`) **before** the DB cascade.

## Sources

- MinIO status: [TT Lab timeline](https://ttlab.hopto.org/blog/2026-07-17-minio-archived-garage-seaweedfs-ceph-rgw?lang=en), [elest.io](https://blog.elest.io/minio-is-in-maintenance-mode-your-guide-to-s3-compatible-storage-alternatives/), [GigeNET comparison](https://www.gigenet.com/blog/minio-alternatives/), [michelangelo issue #672](https://github.com/michelangelo-ai/michelangelo/issues/672), [MinIO CORS docs (AIStor)](https://docs.min.io/aistor/administration/cors-configuration/)
- Garage source: [post_object.rs 2.3.0](https://docs.rs/crate/garage_api_s3/2.3.0/source/post_object.rs), [get.rs 2.3.0](https://docs.rs/crate/garage_api_s3/2.3.0/source/get.rs), [cors.rs 2.3.0](https://docs.rs/crate/garage_api_s3/2.3.0/source/cors.rs)
- RustFS: [S3 protocol docs](https://docs.rustfs.com/administration/protocols/s3), [DeepWiki compatibility](https://deepwiki.com/rustfs/rustfs/12.2-s3-api-compatibility)
- AWS SDK checksum defaults: [AWS data integrity docs](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/s3-checksums.html), [Fly.io thread](https://community.fly.io/t/signaturedoesnotmatch-when-using-pre-signed-url-with-aws-sdk/23549), [Railway thread](https://station.railway.com/questions/internal-server-error-uploading-to-a-buc-1560e040), [Discourse thread](https://meta.discourse.org/t/cant-rebuild-due-to-aws-sdk-gem-bump-and-new-aws-data-integrity-protections/354217/30)
- Presigned POST: [@aws-sdk/s3-presigned-post](https://npmjs.com/package/@aws-sdk/s3-presigned-post), [Encore guide](https://encore.dev/articles/s3-presigned-post), [AWS POST forms](https://docs.aws.amazon.com/AmazonS3/latest/API/HTTPPOSTForms.html)
- Type detection: [file-type](https://www.npmjs.com/package/file-type), [@tokenizer/s3](https://github.com/Borewit/tokenizer-s3)
- ffmpeg wrapper status: [fluent-ffmpeg on npm](https://npmjs.com/package/fluent-ffmpeg)
- PDF rendering: [PDF previews in Node](https://dev.to/imazeo/how-to-generate-pdf-previews-in-nodejs-4iia), [node-poppler](https://www.github.com/Fdawgs/node-poppler), [pdf-to-png-converter](https://npmjs.com/package/pdf-to-png-converter)
- Jobs: [pg-boss](https://github.com/timgit/pg-boss)
