import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { PreviewWorker } from '../src/meeting-files/previews/preview-worker.js';
import { StorageService } from '../src/storage/storage.service.js';
import { SAMPLES } from './file-samples.js';

/** The PRD: a preview is ready (or final) within 60 seconds of the upload. */
const PREVIEW_DEADLINE_MS = 60_000;

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const pdftoppm = process.env.PDFTOPPM_PATH ?? 'pdftoppm';

function installed(command: string, versionArg: string): boolean {
  try {
    execFileSync(command, [versionArg], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const missing = [
  installed(ffmpeg, '-version') ? null : 'ffmpeg',
  installed(pdftoppm, '-v') ? null : 'pdftoppm (poppler)',
].filter(Boolean);
if (missing.length) {
  console.warn(`Skipping preview e2e tests: ${missing.join(' and ')} not installed`);
}

/** Fills the page with a blue rectangle. */
const PAGE_CONTENT = '0.2 0.4 0.8 rg 50 50 495 742 re f';

/** A one-page PDF with a correct cross-reference table, written by hand. */
function onePagePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>',
    `<< /Length ${PAGE_CONTENT.length} >>\nstream\n${PAGE_CONTENT}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** Media made by ffmpeg in a temporary directory (nothing binary is committed). */
function ffmpegSample(name: string, args: string[]): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'preview-e2e-'));
  try {
    const out = join(dir, name);
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args, out]);
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface FileBody {
  id: string;
  previewState: string;
  previewUrl: string | null;
  thumbnailUrl: string | null;
}

interface StartedUpload {
  file: FileBody;
  upload: { url: string; fields: Record<string, string> };
}

// Runs against the real database, the S3 server and the native tools: npm run db:up first.
describe.skipIf(missing.length > 0)('Meeting file previews (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: StorageService;

  const runId = randomUUID();
  const ownerEmail = `e2e-previews-owner-${runId}@example.com`;
  const outsiderEmail = `e2e-previews-outsider-${runId}@example.com`;
  const emails = [ownerEmail, outsiderEmail];
  let ownerToken: string;
  let outsiderToken: string;
  let meetingId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function register(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);
    return (res.body as { accessToken: string }).accessToken;
  }

  /** Uploads through the real flow and returns the completed file's id. */
  async function upload(name: string, bytes: Buffer, mimeType: string): Promise<string> {
    const started = (
      await request(app.getHttpServer())
        .post(`/meetings/${meetingId}/files`)
        .set(auth(ownerToken))
        .send({ name, size: bytes.length, mimeType })
        .expect(201)
    ).body as StartedUpload;

    const form = new FormData();
    for (const [field, value] of Object.entries(started.upload.fields)) form.append(field, value);
    form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }));
    const stored = await fetch(started.upload.url, { method: 'POST', body: form });
    expect(stored.status).toBe(204);

    await request(app.getHttpServer())
      .post(`/meetings/${meetingId}/files/${started.file.id}/complete`)
      .set(auth(ownerToken))
      .expect(200);
    return started.file.id;
  }

  async function listed(fileId: string, token = ownerToken): Promise<FileBody | undefined> {
    const res = await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files`)
      .set(auth(token))
      .expect(200);
    return (res.body as FileBody[]).find((f) => f.id === fileId);
  }

  function getPreview(fileId: string, token = ownerToken) {
    return request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files/${fileId}/preview`)
      .set(auth(token));
  }

  /** Files that got a ready preview, by type, for the tests after the first ones. */
  const readyFiles = new Map<string, string>();

  /** Polls the list until the file's preview leaves `pending`; returns the final state. */
  async function finalPreviewState(fileId: string): Promise<string> {
    const deadline = Date.now() + PREVIEW_DEADLINE_MS;
    for (;;) {
      const res = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files`)
        .set(auth(ownerToken))
        .expect(200);
      const file = (res.body as FileBody[]).find((f) => f.id === fileId);
      if (file && file.previewState !== 'pending') return file.previewState;
      if (Date.now() > deadline) return file?.previewState ?? 'missing';
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);

    ownerToken = await register(ownerEmail);
    outsiderToken = await register(outsiderEmail);
    const meeting = await request(app.getHttpServer())
      .post('/meetings')
      .set(auth(ownerToken))
      .send({ title: 'Previews e2e', date: '2027-01-15T10:00:00.000Z', participants: [] })
      .expect(201);
    meetingId = (meeting.body as { id: string }).id;
  });

  afterAll(async () => {
    // Objects first: the DB cascade does not reach the storage.
    if (meetingId) await storage.deletePrefix(`meetings/${meetingId}/`);
    await prisma.meeting.deleteMany({ where: { owner: { email: { in: emails } } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  it.each([
    [
      'PNG',
      'whiteboard.png',
      'image/png',
      () =>
        sharp({ create: { width: 1600, height: 900, channels: 3, background: '#3366cc' } })
          .png()
          .toBuffer(),
    ],
    ['PDF', 'Отчёт.pdf', 'application/pdf', () => Promise.resolve(onePagePdf())],
    [
      'MP4',
      'recording.mp4',
      'video/mp4',
      // The index (moov) is written at the end, as most recorders do: ffmpeg must seek to it.
      () =>
        Promise.resolve(
          ffmpegSample('clip.mp4', [
            '-f',
            'lavfi',
            '-i',
            'testsrc=duration=3:size=1280x720:rate=10',
          ]),
        ),
    ],
  ])(
    'a %s gets a WebP preview within 60 seconds',
    async (_type, name, mimeType, makeBytes) => {
      const fileId = await upload(name, await makeBytes(), mimeType);

      await expect(finalPreviewState(fileId)).resolves.toBe('ready');

      const row = await prisma.meetingFile.findUniqueOrThrow({ where: { id: fileId } });
      expect(row.previewKey).toBe(`meetings/${meetingId}/previews/${fileId}.webp`);

      // The endpoint and the list both give a presigned URL of a WebP.
      const { url } = (await getPreview(fileId).expect(200)).body as { url: string };
      expect((await listed(fileId))?.previewUrl).toEqual(expect.stringContaining(row.previewKey!));
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/webp');
      const image = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
      expect(image.format).toBe('webp');
      expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(960);
      // Browsers may cache it: a preview never changes.
      expect(res.headers.get('cache-control')).toBe('private, max-age=3600, immutable');

      // The list's thumbnail: a small square WebP of its own.
      expect(row.previewThumbnailKey).toBe(`meetings/${meetingId}/previews/${fileId}-thumb.webp`);
      const file = await listed(fileId);
      expect(file?.thumbnailUrl).toEqual(expect.stringContaining(row.previewThumbnailKey!));
      const thumb = await fetch(file!.thumbnailUrl!);
      expect(thumb.status).toBe(200);
      const thumbImage = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata();
      expect(thumbImage).toMatchObject({ format: 'webp', width: 160, height: 160 });

      // Signed for a fixed window, so a second list in the same window has the same URLs and the
      // browser cache can serve them. A window boundary between the two calls is not a failure.
      const again = await listed(fileId);
      const window = (u: string) => new URL(u).searchParams.get('X-Amz-Date');
      if (window(again!.previewUrl!) === window(file!.previewUrl!)) {
        expect(again?.previewUrl).toBe(file?.previewUrl);
        expect(again?.thumbnailUrl).toBe(file?.thumbnailUrl);
      }

      readyFiles.set(_type, fileId);
    },
    PREVIEW_DEADLINE_MS + 10_000,
  );

  it.each([
    [
      'MP3',
      'call.mp3',
      'audio/mpeg',
      () => ffmpegSample('call.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2']),
    ],
    [
      'DOCX',
      'notes.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      () => SAMPLES.docx,
    ],
  ])('a %s ends as unsupported', async (_type, name, mimeType, makeBytes) => {
    const fileId = await upload(name, makeBytes(), mimeType);

    await expect(finalPreviewState(fileId)).resolves.toBe('unsupported');
    expect(await listed(fileId)).toMatchObject({ previewUrl: null, thumbnailUrl: null });
    await getPreview(fileId).expect(404);
  });

  it(
    'a corrupted PDF ends as failed and can still be downloaded',
    async () => {
      const fileId = await upload('broken.pdf', SAMPLES.pdf, 'application/pdf');

      await expect(finalPreviewState(fileId)).resolves.toBe('failed');
      await getPreview(fileId).expect(404);

      const download = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${fileId}/download`)
        .set(auth(ownerToken))
        .expect(200);
      const res = await fetch((download.body as { url: string }).url);
      expect(Buffer.from(await res.arrayBuffer())).toEqual(SAMPLES.pdf);
    },
    PREVIEW_DEADLINE_MS + 10_000,
  );

  it('an outsider gets 404 for the list and for a ready preview', async () => {
    const fileId = readyFiles.get('PNG');
    expect(fileId).toBeDefined();
    await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files`)
      .set(auth(outsiderToken))
      .expect(404);
    await getPreview(fileId!, outsiderToken).expect(404);
  });

  it('a job interrupted by a restart is picked up again once its lease expires', async () => {
    const fileId = readyFiles.get('PNG');
    expect(fileId).toBeDefined();
    const key = `meetings/${meetingId}/previews/${fileId}.webp`;
    // The state a crash mid-job leaves: claimed once, lease expired, no preview stored.
    await storage.delete([key]);
    await prisma.meetingFile.update({
      where: { id: fileId },
      data: {
        previewState: 'pending',
        previewKey: null,
        previewAttempts: 1,
        previewLeaseUntil: new Date(Date.now() - 1000),
      },
    });

    await app.get(PreviewWorker).poll();

    await expect(finalPreviewState(fileId!)).resolves.toBe('ready');
    await expect(storage.head(key)).resolves.not.toBeNull();
  });

  it('deleting a file removes its preview, and the preview link returns 404', async () => {
    const fileId = readyFiles.get('PDF');
    expect(fileId).toBeDefined();
    const key = `meetings/${meetingId}/previews/${fileId}.webp`;
    const thumbnailKey = `meetings/${meetingId}/previews/${fileId}-thumb.webp`;
    await expect(storage.head(key)).resolves.not.toBeNull();
    await expect(storage.head(thumbnailKey)).resolves.not.toBeNull();

    await request(app.getHttpServer())
      .delete(`/meetings/${meetingId}/files/${fileId}`)
      .set(auth(ownerToken))
      .expect(204);

    await getPreview(fileId!).expect(404);
    await expect(storage.head(key)).resolves.toBeNull();
    await expect(storage.head(thumbnailKey)).resolves.toBeNull();
  });
});
