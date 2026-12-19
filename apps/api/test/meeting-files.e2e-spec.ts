import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { FILE_TYPES } from '../src/meeting-files/file-kinds.js';
import {
  ABANDONED_AFTER_MS,
  MeetingFilesService,
} from '../src/meeting-files/meeting-files.service.js';
import { StorageService } from '../src/storage/storage.service.js';
import { pdf, SAMPLES } from './file-samples.js';

interface FileBody {
  id: string;
  meetingId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  uploader: { id: string; email: string };
  uploadedAt: string | null;
}

interface StartedUpload {
  file: FileBody;
  upload: { url: string; fields: Record<string, string> };
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A "PDF" of any size: a real header (all type detection reads) and a random body. */
function makePdf(size: number): Buffer {
  const bytes = randomBytes(size);
  bytes.write('%PDF-1.7\n', 0, 'latin1');
  return bytes;
}

/** Sends the file the way a browser does: a multipart POST with the policy fields, file last. */
async function uploadToStorage(upload: StartedUpload['upload'], bytes: Buffer, type: string) {
  const form = new FormData();
  for (const [name, value] of Object.entries(upload.fields)) form.append(name, value);
  form.append('file', new Blob([new Uint8Array(bytes)], { type }));
  return fetch(upload.url, { method: 'POST', body: form });
}

// Runs against the real database (DATABASE_URL) and the S3 server (S3_*): npm run db:up first.
describe('Meeting files (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let storage: StorageService;

  const runId = randomUUID();
  const ownerEmail = `e2e-files-owner-${runId}@example.com`;
  const participantEmail = `e2e-files-participant-${runId}@example.com`;
  const otherParticipantEmail = `e2e-files-other-${runId}@example.com`;
  const outsiderEmail = `e2e-files-outsider-${runId}@example.com`;
  const emails = [ownerEmail, participantEmail, otherParticipantEmail, outsiderEmail];
  const password = 'password123';
  let ownerToken: string;
  let participantToken: string;
  let otherParticipantToken: string;
  let outsiderToken: string;
  let meetingId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function register(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password })
      .expect(201);
    return (res.body as { accessToken: string }).accessToken;
  }

  function startUpload(token: string, body: object) {
    return request(app.getHttpServer())
      .post(`/meetings/${meetingId}/files`)
      .set(auth(token))
      .send(body);
  }

  /** The whole happy path for one user; returns the completed file and the upload it used. */
  async function uploadFile(
    token: string,
    name: string,
    bytes: Buffer,
  ): Promise<{ file: FileBody; upload: StartedUpload['upload'] }> {
    const started = (
      await startUpload(token, { name, size: bytes.length, mimeType: 'application/pdf' }).expect(
        201,
      )
    ).body as StartedUpload;

    const stored = await uploadToStorage(started.upload, bytes, 'application/pdf');
    expect(stored.status).toBe(204);

    const completed = await request(app.getHttpServer())
      .post(`/meetings/${meetingId}/files/${started.file.id}/complete`)
      .set(auth(token))
      .expect(200);
    return { file: completed.body as FileBody, upload: started.upload };
  }

  /** Uploads bytes under a name and returns the response of `complete`, whatever it is. */
  async function uploadAndComplete(token: string, name: string, bytes: Buffer, mimeType: string) {
    const started = (await startUpload(token, { name, size: bytes.length, mimeType }).expect(201))
      .body as StartedUpload;
    const stored = await uploadToStorage(
      started.upload,
      bytes,
      started.upload.fields['Content-Type'] ?? mimeType,
    );
    expect(stored.status).toBe(204);
    const completed = await request(app.getHttpServer())
      .post(`/meetings/${meetingId}/files/${started.file.id}/complete`)
      .set(auth(token));
    return { fileId: started.file.id, completed };
  }

  /** Asserts that a file left nothing behind: no row and no object under its keys. */
  async function expectNothingLeft(fileId: string) {
    await expect(prisma.meetingFile.count({ where: { id: fileId } })).resolves.toBe(0);
    await expect(storage.listKeys(`meetings/${meetingId}/files/${fileId}/`)).resolves.toEqual([]);
    await expect(storage.head(`meetings/${meetingId}/uploads/${fileId}`)).resolves.toBeNull();
  }

  async function downloadBytes(token: string, fileId: string): Promise<Uint8Array> {
    const download = await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files/${fileId}/download`)
      .set(auth(token))
      .expect(200);
    const res = await fetch((download.body as { url: string }).url);
    expect(res.status).toBe(200);
    return new Uint8Array(await res.arrayBuffer());
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);

    ownerToken = await register(ownerEmail);
    participantToken = await register(participantEmail);
    otherParticipantToken = await register(otherParticipantEmail);
    outsiderToken = await register(outsiderEmail);

    const meeting = await request(app.getHttpServer())
      .post('/meetings')
      .set(auth(ownerToken))
      .send({
        title: 'Files e2e',
        date: '2027-01-15T10:00:00.000Z',
        participants: [participantEmail, otherParticipantEmail],
      })
      .expect(201);
    meetingId = (meeting.body as { id: string }).id;
  });

  afterAll(async () => {
    // Objects first: the DB cascade does not reach the storage.
    const meetings = await prisma.meeting.findMany({
      where: { owner: { email: { in: emails } } },
      select: { id: true },
    });
    for (const { id } of meetings) await storage.deletePrefix(`meetings/${id}/`);
    await prisma.meeting.deleteMany({ where: { owner: { email: { in: emails } } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  it.each([
    ['owner', () => ownerToken, 'Отчёт владельца.pdf'],
    ['participant', () => participantToken, 'participant notes.pdf'],
  ])(
    'the %s uploads a 5 MB PDF, sees it in the list and downloads the same bytes',
    async (_role, token, name) => {
      const bytes = makePdf(5 * 1024 * 1024);

      const { file } = await uploadFile(token(), name, bytes);
      expect(file).toMatchObject({
        meetingId,
        name,
        mimeType: 'application/pdf',
        size: bytes.length,
        kind: 'document',
      });
      expect(file.uploadedAt).toEqual(expect.any(String));

      const stored = await prisma.meetingFile.findUniqueOrThrow({ where: { id: file.id } });
      expect(stored.uploadStatus).toBe('uploaded');
      expect(stored.size).toBe(BigInt(bytes.length));

      const list = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files`)
        .set(auth(token()))
        .expect(200);
      const listed = (list.body as FileBody[]).find((f) => f.id === file.id);
      // The preview job runs in the background and may already have moved previewState on.
      expect({ ...listed, previewState: undefined }).toEqual({ ...file, previewState: undefined });
      expect(listed?.uploader.email).toBe(file.uploader.email);

      const download = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${file.id}/download`)
        .set(auth(token()))
        .expect(200);
      const res = await fetch((download.body as { url: string }).url);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      expect(res.headers.get('content-disposition')).toContain(
        `filename*=UTF-8''${encodeURIComponent(name)}`,
      );
      expect(sha256(new Uint8Array(await res.arrayBuffer()))).toBe(sha256(bytes));
    },
  );

  it('lists files of both users to each of them', async () => {
    for (const token of [ownerToken, participantToken]) {
      const res = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files`)
        .set(auth(token))
        .expect(200);
      const uploaders = (res.body as FileBody[]).map((f) => f.uploader.email).sort();
      expect(uploaders).toEqual([ownerEmail, participantEmail].sort());
    }
  });

  it('cannot replace a completed file by re-using its upload policy', async () => {
    const original = makePdf(4096);
    const { file, upload } = await uploadFile(participantToken, 'contract.pdf', original);

    // The policy is still valid, so storage accepts the bytes, but only into the upload key.
    const replaced = await uploadToStorage(upload, makePdf(4096), 'application/pdf');
    expect(replaced.status).toBe(204);

    expect(sha256(await downloadBytes(ownerToken, file.id))).toBe(sha256(original));
  });

  it('allows a browser upload from the web origin (CORS preflight)', async () => {
    const started = (
      await startUpload(ownerToken, {
        name: 'cors.pdf',
        size: 10,
        mimeType: 'application/pdf',
      }).expect(201)
    ).body as StartedUpload;
    const origin = process.env.WEB_ORIGIN ?? 'http://localhost:3000';

    // An XHR with upload progress listeners is preflighted; Node's fetch never is, so send it.
    const res = await fetch(started.upload.url, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });

    expect(res.ok).toBe(true);
    expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
  });

  it('returns 404 when completing a file through another meeting', async () => {
    const other = await request(app.getHttpServer())
      .post('/meetings')
      .set(auth(ownerToken))
      .send({ title: 'Other', date: '2027-02-01T10:00:00.000Z', participants: [] })
      .expect(201);
    const otherId = (other.body as { id: string }).id;
    const started = (
      await startUpload(ownerToken, {
        name: 'a.pdf',
        size: 10,
        mimeType: 'application/pdf',
      }).expect(201)
    ).body as StartedUpload;
    expect((await uploadToStorage(started.upload, makePdf(10), 'application/pdf')).status).toBe(
      204,
    );

    for (const path of [
      `/meetings/${otherId}/files/${started.file.id}/complete`,
      `/meetings/${otherId}/files/${started.file.id}/download`,
    ]) {
      const req = request(app.getHttpServer());
      await (path.endsWith('complete') ? req.post(path) : req.get(path))
        .set(auth(ownerToken))
        .expect(404);
    }
  });

  it('rejects a body larger than the declared size at the storage', async () => {
    const started = (
      await startUpload(ownerToken, {
        name: 'big.pdf',
        size: 1024,
        mimeType: 'application/pdf',
      }).expect(201)
    ).body as StartedUpload;

    const stored = await uploadToStorage(started.upload, makePdf(1025), 'application/pdf');
    expect(stored.ok).toBe(false);

    const completed = await request(app.getHttpServer())
      .post(`/meetings/${meetingId}/files/${started.file.id}/complete`)
      .set(auth(ownerToken))
      .expect(409);
    expect(completed.body).toMatchObject({ code: 'uploadIncomplete' });
  });

  it('does not list or download a file whose upload was never completed', async () => {
    const started = (
      await startUpload(ownerToken, {
        name: 'pending.pdf',
        size: 10,
        mimeType: 'application/pdf',
      }).expect(201)
    ).body as StartedUpload;

    const list = await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files`)
      .set(auth(ownerToken))
      .expect(200);
    expect((list.body as FileBody[]).map((f) => f.id)).not.toContain(started.file.id);

    await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files/${started.file.id}/download`)
      .set(auth(ownerToken))
      .expect(404);
  });

  describe('content checks on completion', () => {
    const allowed = Object.entries(SAMPLES).filter(([ext]) => ext !== 'exe');

    it.each(allowed)('accepts a real .%s file', async (ext, bytes) => {
      const type = FILE_TYPES[ext]!;
      const { completed } = await uploadAndComplete(
        ownerToken,
        `sample.${ext}`,
        bytes,
        type.mimeType,
      );

      expect(completed.status).toBe(200);
      expect(completed.body).toMatchObject({ kind: type.kind, mimeType: type.mimeType });
    });

    it('serves the checked copy, not the upload key', async () => {
      const bytes = pdf(2048);
      const { fileId, completed } = await uploadAndComplete(
        ownerToken,
        'served.pdf',
        bytes,
        'application/pdf',
      );
      expect(completed.status).toBe(200);

      const row = await prisma.meetingFile.findUniqueOrThrow({ where: { id: fileId } });
      expect(row.storageKey).toMatch(new RegExp(`^meetings/${meetingId}/files/${fileId}/`));
      await expect(storage.listKeys(`meetings/${meetingId}/files/${fileId}/`)).resolves.toEqual([
        row.storageKey,
      ]);
      await expect(storage.head(`meetings/${meetingId}/uploads/${fileId}`)).resolves.toBeNull();
      expect(sha256(await downloadBytes(ownerToken, fileId))).toBe(sha256(bytes));
    });

    it.each([
      [
        'an .exe renamed to .pdf',
        'setup.pdf',
        SAMPLES.exe,
        'application/pdf',
        415,
        'unsupportedType',
      ],
      ['a PNG renamed to .pdf', 'image.pdf', SAMPLES.png, 'application/pdf', 422, 'typeMismatch'],
      [
        'binary bytes named .txt',
        'notes.txt',
        randomBytes(512),
        'text/plain',
        415,
        'unsupportedType',
      ],
    ])(
      'rejects %s and leaves nothing behind',
      async (_case, name, bytes, mimeType, status, code) => {
        const { fileId, completed } = await uploadAndComplete(
          participantToken,
          name,
          bytes,
          mimeType,
        );

        expect(completed.status).toBe(status);
        expect(completed.body).toMatchObject({ code });
        await expectNothingLeft(fileId);
      },
    );
  });

  describe('playback', () => {
    it('serves a recording inline with Range support, and 404 for a document', async () => {
      const bytes = SAMPLES.mp4!;
      const { fileId, completed } = await uploadAndComplete(
        participantToken,
        'call.mp4',
        bytes,
        'video/mp4',
      );
      expect(completed.status).toBe(200);

      const playback = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${fileId}/playback`)
        .set(auth(ownerToken))
        .expect(200);
      // Seeking: the media element asks for a byte range of the same URL.
      const res = await fetch((playback.body as { url: string }).url, {
        headers: { Range: 'bytes=4-15' },
      });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-type')).toBe('video/mp4');
      expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes.subarray(4, 16));
      // Garage sends the overridden disposition on full responses only; media elements ignore it.
      const full = await fetch((playback.body as { url: string }).url);
      expect(full.headers.get('content-disposition')).toMatch(/^inline; /);

      const { file } = await uploadFile(ownerToken, 'notes.pdf', makePdf(1024));
      await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${file.id}/playback`)
        .set(auth(ownerToken))
        .expect(404);
      await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${fileId}/playback`)
        .set(auth(outsiderToken))
        .expect(404);
    });
  });

  describe('size limits', () => {
    const MB = 1024 ** 2;

    /** Rows and objects of the meeting, to show that a rejection added neither. */
    async function snapshot() {
      return {
        rows: await prisma.meetingFile.count({ where: { meetingId } }),
        keys: (await storage.listKeys(`meetings/${meetingId}/`)).sort(),
      };
    }

    it.each([
      ['a 101 MB PDF', 'big.pdf', 101 * MB, 'application/pdf'],
      ['a recording over 2 GB', 'long.mp4', 2 * 1024 * MB + 1, 'video/mp4'],
      ['a recording of 5 GB', 'huge.webm', 5 * 1024 * MB, 'video/webm'],
    ])('rejects %s with 413 fileTooLarge and creates nothing', async (_c, name, size, mimeType) => {
      const before = await snapshot();

      const res = await startUpload(participantToken, { name, size, mimeType }).expect(413);

      expect(res.body).toMatchObject({ code: 'fileTooLarge' });
      await expect(snapshot()).resolves.toEqual(before);
    });

    it('rejects an .exe at request time with 415 unsupportedType', async () => {
      const before = await snapshot();

      const res = await startUpload(participantToken, {
        name: 'setup.exe',
        size: 1024,
        mimeType: 'application/x-msdownload',
      }).expect(415);

      expect(res.body).toMatchObject({ code: 'unsupportedType' });
      await expect(snapshot()).resolves.toEqual(before);
    });

    it('stores nothing when 101 MB are sent under a small declared size', async () => {
      const started = (
        await startUpload(participantToken, {
          name: 'small.pdf',
          size: 1024,
          mimeType: 'application/pdf',
        }).expect(201)
      ).body as StartedUpload;

      // Storage stops reading once the body passes the policy's size: an error status, or the
      // connection is reset before the client finishes sending.
      const stored = await uploadToStorage(started.upload, makePdf(101 * MB), 'application/pdf')
        .then((res) => res.ok)
        .catch(() => false);

      expect(stored).toBe(false);
      await expect(
        storage.head(`meetings/${meetingId}/uploads/${started.file.id}`),
      ).resolves.toBeNull();
      const completed = await request(app.getHttpServer())
        .post(`/meetings/${meetingId}/files/${started.file.id}/complete`)
        .set(auth(participantToken))
        .expect(409);
      expect(completed.body).toMatchObject({ code: 'uploadIncomplete' });
      // The pending row is left for the abandoned-upload sweeper (see below).
    }, 60_000);
  });

  describe('abandoned uploads', () => {
    /** Starts an upload and sends the bytes, but never completes it. */
    async function abandon(name: string) {
      const bytes = pdf(256);
      const started = (
        await startUpload(ownerToken, { name, size: bytes.length, mimeType: 'application/pdf' })
      ).body as StartedUpload;
      expect((await uploadToStorage(started.upload, bytes, 'application/pdf')).status).toBe(204);
      return started.file.id;
    }

    // Runs the real sweep, which also removes stale pending rows of other runs in the shared dev
    // database; hence `toBeGreaterThanOrEqual(1)` below.
    it('removes old pending uploads with their objects and keeps everything else', async () => {
      const old = await abandon('old.pdf');
      const fresh = await abandon('fresh.pdf');
      const { file: completed } = await uploadFile(ownerToken, 'kept.pdf', pdf(256));
      const longAgo = new Date(Date.now() - ABANDONED_AFTER_MS - 60_000);
      await prisma.meetingFile.updateMany({
        where: { id: { in: [old, completed.id] } },
        data: { createdAt: longAgo },
      });

      const removed = await app.get(MeetingFilesService).removeAbandonedUploads();

      expect(removed).toBeGreaterThanOrEqual(1);
      await expectNothingLeft(old);
      await expect(prisma.meetingFile.count({ where: { id: fresh } })).resolves.toBe(1);
      await expect(storage.head(`meetings/${meetingId}/uploads/${fresh}`)).resolves.not.toBeNull();
      expect(sha256(await downloadBytes(ownerToken, completed.id))).toHaveLength(64);
    });
  });

  describe('deleting a file', () => {
    const remove = (token: string, fileId: string) =>
      request(app.getHttpServer())
        .delete(`/meetings/${meetingId}/files/${fileId}`)
        .set(auth(token));

    async function listed(token: string, fileId: string) {
      const res = await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files`)
        .set(auth(token))
        .expect(200);
      return (res.body as (FileBody & { canDelete: boolean })[]).find((f) => f.id === fileId);
    }

    it('tells each user whether they may delete a file', async () => {
      const { file } = await uploadFile(participantToken, 'mine.pdf', pdf(256));

      await expect(listed(participantToken, file.id)).resolves.toMatchObject({ canDelete: true });
      await expect(listed(ownerToken, file.id)).resolves.toMatchObject({ canDelete: true });
      await expect(listed(otherParticipantToken, file.id)).resolves.toMatchObject({
        canDelete: false,
      });
    });

    it.each([
      ['uploader', () => participantToken],
      ['meeting owner', () => ownerToken],
    ])('the %s deletes it: gone from the list, links 404, objects removed', async (_r, token) => {
      const { file } = await uploadFile(participantToken, 'to-delete.pdf', pdf(512));
      const row = await prisma.meetingFile.findUniqueOrThrow({ where: { id: file.id } });
      const earlier = (
        await request(app.getHttpServer())
          .get(`/meetings/${meetingId}/files/${file.id}/download`)
          .set(auth(ownerToken))
          .expect(200)
      ).body as { url: string };

      await remove(token(), file.id).expect(204);

      await expect(listed(ownerToken, file.id)).resolves.toBeUndefined();
      await request(app.getHttpServer())
        .get(`/meetings/${meetingId}/files/${file.id}/download`)
        .set(auth(ownerToken))
        .expect(404);
      // A URL signed before the deletion stops working too: the object is gone.
      expect((await fetch(earlier.url)).status).toBe(404);
      await expect(storage.head(row.storageKey)).resolves.toBeNull();
      await expectNothingLeft(file.id);
      await remove(token(), file.id).expect(404);
    });

    it('refuses another participant with 403 forbidden and keeps the file', async () => {
      const { file } = await uploadFile(participantToken, 'keep.pdf', pdf(256));

      const res = await remove(otherParticipantToken, file.id).expect(403);

      expect(res.body).toMatchObject({ code: 'forbidden' });
      await expect(listed(ownerToken, file.id)).resolves.toBeDefined();
      expect(sha256(await downloadBytes(ownerToken, file.id))).toHaveLength(64);
    });
  });

  describe('deleteAllForMeeting', () => {
    it('removes every object of the meeting', async () => {
      const other = await request(app.getHttpServer())
        .post('/meetings')
        .set(auth(ownerToken))
        .send({ title: 'To be deleted', date: '2027-03-01T10:00:00.000Z', participants: [] })
        .expect(201);
      const otherId = (other.body as { id: string }).id;
      const started = (
        await request(app.getHttpServer())
          .post(`/meetings/${otherId}/files`)
          .set(auth(ownerToken))
          .send({ name: 'a.pdf', size: 256, mimeType: 'application/pdf' })
          .expect(201)
      ).body as StartedUpload;
      expect((await uploadToStorage(started.upload, pdf(256), 'application/pdf')).status).toBe(204);
      await request(app.getHttpServer())
        .post(`/meetings/${otherId}/files/${started.file.id}/complete`)
        .set(auth(ownerToken))
        .expect(200);
      expect(await storage.listKeys(`meetings/${otherId}/`)).toHaveLength(1);

      await app.get(MeetingFilesService).deleteAllForMeeting(otherId);

      await expect(storage.listKeys(`meetings/${otherId}/`)).resolves.toEqual([]);
    });
  });

  it('returns 400 for invalid upload input', async () => {
    await startUpload(ownerToken, { name: '', size: 0, mimeType: 'pdf' }).expect(400);
  });

  describe('an outsider', () => {
    let fileId: string;

    beforeAll(async () => {
      const { file } = await uploadFile(ownerToken, 'secret.pdf', makePdf(1024));
      fileId = file.id;
    });

    it.each([
      ['POST', () => `/meetings/${meetingId}/files`],
      ['POST', () => `/meetings/${meetingId}/files/${fileId}/complete`],
      ['GET', () => `/meetings/${meetingId}/files`],
      ['GET', () => `/meetings/${meetingId}/files/${fileId}/download`],
      ['GET', () => `/meetings/${meetingId}/files/${fileId}/playback`],
      ['DELETE', () => `/meetings/${meetingId}/files/${fileId}`],
    ])('gets 404 for %s %s', async (method, path) => {
      const server = request(app.getHttpServer());
      const req =
        method === 'POST'
          ? server.post(path()).send({ name: 'x.pdf', size: 10, mimeType: 'application/pdf' })
          : method === 'DELETE'
            ? server.delete(path())
            : server.get(path());
      await req.set(auth(outsiderToken)).expect(404);
    });

    it('creates nothing when trying to upload', async () => {
      const outsider = await prisma.user.findUniqueOrThrow({ where: { email: outsiderEmail } });
      await expect(prisma.meetingFile.count({ where: { uploaderId: outsider.id } })).resolves.toBe(
        0,
      );
    });
  });

  it.each([
    ['POST', '/files'],
    ['GET', '/files'],
    ['GET', `/files/${randomUUID()}/download`],
    ['DELETE', `/files/${randomUUID()}`],
  ])('returns 401 without a token for %s %s', async (method, suffix) => {
    const path = `/meetings/${randomUUID()}${suffix}`;
    const server = request(app.getHttpServer());
    const req =
      method === 'POST'
        ? server.post(path).send({})
        : method === 'DELETE'
          ? server.delete(path)
          : server.get(path);
    await req.expect(401);
  });

  it('returns 404 for a malformed meeting or file id', async () => {
    await request(app.getHttpServer())
      .get('/meetings/not-a-uuid/files')
      .set(auth(ownerToken))
      .expect(404);
    await request(app.getHttpServer())
      .get(`/meetings/${meetingId}/files/not-a-uuid/download`)
      .set(auth(ownerToken))
      .expect(404);
  });
});
