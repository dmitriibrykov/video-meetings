import { HttpException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MeetingsService } from '../meetings/meetings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import { previewKeyFor, thumbnailKeyFor } from './previews/preview-key.js';
import { PreviewWorker } from './previews/preview-worker.js';
import {
  ABANDONED_AFTER_MS,
  canDeleteFile,
  fileKeyPrefix,
  MeetingFilesService,
  newStorageKey,
  toFileDto,
  uploadKeyFor,
} from './meeting-files.service.js';

const alice = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' };
const bob = { id: '44444444-4444-4444-8444-444444444444', email: 'bob@example.com' };
const carol = { id: '55555555-5555-4555-8555-555555555555', email: 'carol@example.com' };
/** Another participant: may see and download, but not delete Bob's files. */
const dave = { id: '66666666-6666-4666-8666-666666666666', email: 'dave@example.com' };
const meetingId = '22222222-2222-4222-8222-222222222222';
const fileId = '33333333-3333-4333-8333-333333333333';

const meeting = {
  id: meetingId,
  title: 'Sprint planning',
  date: new Date('2027-01-15T10:00:00.000Z'),
  participants: [bob.email, dave.email],
  ownerId: alice.id,
  createdAt: new Date('2026-12-11T09:00:00.000Z'),
  updatedAt: new Date('2026-12-11T09:00:00.000Z'),
};

const pendingFile = {
  id: fileId,
  meetingId,
  uploaderId: bob.id,
  uploader: { id: bob.id, email: bob.email },
  originalName: 'Отчёт.pdf',
  mimeType: 'application/pdf',
  size: 5_000_000n,
  storageKey: `${fileKeyPrefix(meetingId, fileId)}initial`,
  kind: 'document' as const,
  uploadStatus: 'pending' as const,
  uploadedAt: null,
  previewState: 'pending' as const,
  previewKey: null,
  previewThumbnailKey: null,
  previewAttempts: 0,
  previewLeaseUntil: null,
  createdAt: new Date('2026-12-16T10:00:00.000Z'),
  updatedAt: new Date('2026-12-16T10:00:00.000Z'),
};

const uploadedFile = {
  ...pendingFile,
  storageKey: `${fileKeyPrefix(meetingId, fileId)}checked`,
  uploadStatus: 'uploaded' as const,
  uploadedAt: new Date('2026-12-16T10:01:00.000Z'),
};

const previewKey = `meetings/${meetingId}/previews/${fileId}.webp`;
const thumbnailKey = `meetings/${meetingId}/previews/${fileId}-thumb.webp`;

const readyFile = {
  ...uploadedFile,
  previewState: 'ready' as const,
  previewKey: previewKey as string | null,
  previewThumbnailKey: thumbnailKey as string | null,
};

describe('MeetingFilesService', () => {
  let service: MeetingFilesService;

  const prisma = {
    $queryRaw: vi.fn(),
    meetingFile: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  const meetings = { findOneForUser: vi.fn() };
  const previews = { kick: vi.fn() };
  const storage = {
    presignUpload: vi.fn(),
    presignDownload: vi.fn(),
    head: vi.fn(),
    copy: vi.fn(),
    delete: vi.fn(),
    detectMimeType: vi.fn(),
    readFirstBytes: vi.fn(),
    listKeys: vi.fn(),
    deletePrefix: vi.fn(),
  };

  /** The meetings visibility rule: owner and participants see it, everyone else gets 404. */
  function meetingVisibleTo(...users: { id: string }[]) {
    meetings.findOneForUser.mockImplementation((user: { id: string }) =>
      users.some((u) => u.id === user.id)
        ? Promise.resolve(meeting)
        : Promise.reject(new NotFoundException('Meeting not found')),
    );
  }

  beforeEach(async () => {
    vi.resetAllMocks();
    meetingVisibleTo(alice, bob, dave);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MeetingFilesService,
        { provide: PrismaService, useValue: prisma },
        { provide: MeetingsService, useValue: meetings },
        { provide: StorageService, useValue: storage },
        { provide: PreviewWorker, useValue: previews },
      ],
    }).compile();

    service = moduleRef.get(MeetingFilesService);
  });

  describe('helpers', () => {
    it('lays out keys under the meeting prefix', () => {
      expect(fileKeyPrefix('m', 'f')).toBe('meetings/m/files/f/');
      expect(newStorageKey('m', 'f')).toMatch(/^meetings\/m\/files\/f\/[0-9a-f-]{36}$/);
      expect(newStorageKey('m', 'f')).not.toBe(newStorageKey('m', 'f'));
      expect(uploadKeyFor('m', 'f')).toBe('meetings/m/uploads/f');
    });

    it('maps a row to a DTO with a numeric size', () => {
      expect(toFileDto(uploadedFile, false)).toEqual({
        id: fileId,
        meetingId,
        name: 'Отчёт.pdf',
        mimeType: 'application/pdf',
        size: 5_000_000,
        kind: 'document',
        previewState: 'pending',
        previewUrl: null,
        thumbnailUrl: null,
        uploader: { id: bob.id, email: bob.email },
        uploadedAt: uploadedFile.uploadedAt,
        createdAt: uploadedFile.createdAt,
        canDelete: false,
      });
    });

    it.each([
      ['the uploader', bob, true],
      ['the meeting owner', alice, true],
      ['another participant', dave, false],
    ])('canDeleteFile: %s → %s', (_who, user, allowed) => {
      expect(canDeleteFile(user, uploadedFile, meeting)).toBe(allowed);
    });
  });

  describe('startUpload', () => {
    const dto = { name: 'Отчёт.pdf', size: 5_000_000, mimeType: 'application/pdf' };
    const upload = { url: 'http://s3/meeting-files', fields: { key: 'k' } };

    it.each([
      ['owner', alice],
      ['participant', bob],
    ])('lets the %s start an upload', async (_role, user) => {
      prisma.meetingFile.create.mockImplementation(({ data }: { data: typeof pendingFile }) =>
        Promise.resolve({ ...pendingFile, ...data, uploader: user }),
      );
      storage.presignUpload.mockResolvedValue(upload);

      const result = await service.startUpload(user, meetingId, dto);

      const [[{ data }]] = prisma.meetingFile.create.mock.calls as [[{ data: typeof pendingFile }]];
      expect(data).toMatchObject({
        meetingId,
        uploaderId: user.id,
        originalName: 'Отчёт.pdf',
        mimeType: 'application/pdf',
        size: 5_000_000n,
        kind: 'document',
        storageKey: expect.stringMatching(
          new RegExp(`^meetings/${meetingId}/files/${data.id}/`),
        ) as unknown,
      });
      expect(storage.presignUpload).toHaveBeenCalledWith({
        // The client uploads to the upload key; the final key only ever holds checked copies.
        key: uploadKeyFor(meetingId, data.id),
        contentType: 'application/pdf',
        size: 5_000_000,
        expiresIn: 900,
      });
      expect(result).toEqual({
        file: expect.objectContaining({ id: data.id, size: 5_000_000 }) as unknown,
        upload,
      });
    });

    it('gives recordings a longer upload window', async () => {
      prisma.meetingFile.create.mockResolvedValue({ ...pendingFile, kind: 'recording' });
      storage.presignUpload.mockResolvedValue(upload);

      await service.startUpload(alice, meetingId, {
        name: 'call.mp4',
        size: 2 * 1024 ** 3,
        mimeType: 'video/mp4',
      });

      expect(storage.presignUpload).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'video/mp4', expiresIn: 3600 }),
      );
    });

    it('stores the canonical MIME type of the extension, not the reported one', async () => {
      prisma.meetingFile.create.mockResolvedValue({ ...pendingFile, kind: 'recording' });
      storage.presignUpload.mockResolvedValue(upload);

      await service.startUpload(alice, meetingId, {
        name: 'voice.m4a',
        size: 1000,
        mimeType: 'audio/x-m4a',
      });

      const [[{ data }]] = prisma.meetingFile.create.mock.calls as [[{ data: typeof pendingFile }]];
      expect(data).toMatchObject({ mimeType: 'audio/mp4', kind: 'recording' });
      expect(storage.presignUpload).toHaveBeenCalledWith(
        expect.objectContaining({ contentType: 'audio/mp4' }),
      );
    });

    it.each([
      [
        'a document over 100 MB',
        { name: 'big.pdf', size: 100 * 1024 ** 2 + 1 },
        413,
        'fileTooLarge',
      ],
      [
        'a recording over 2 GB',
        { name: 'long.mp4', size: 2 * 1024 ** 3 + 1, mimeType: 'video/mp4' },
        413,
        'fileTooLarge',
      ],
      [
        'an unknown extension',
        { name: 'setup.exe', mimeType: 'application/octet-stream' },
        415,
        'unsupportedType',
      ],
      ['a name without an extension', { name: 'README' }, 415, 'unsupportedType'],
      [
        'a MIME type contradicting the extension',
        { mimeType: 'image/png' },
        415,
        'unsupportedType',
      ],
    ])('rejects %s without creating anything', async (_case, override, status, code) => {
      const error = await service
        .startUpload(alice, meetingId, { ...dto, ...override })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(status);
      expect((error as HttpException).getResponse()).toMatchObject({ code });
      expect(prisma.meetingFile.create).not.toHaveBeenCalled();
      expect(storage.presignUpload).not.toHaveBeenCalled();
    });

    it('checks visibility before the type, so an outsider learns nothing', async () => {
      await expect(
        service.startUpload(carol, meetingId, { ...dto, name: 'setup.exe' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns 404 to an outsider without creating anything', async () => {
      await expect(service.startUpload(carol, meetingId, dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.create).not.toHaveBeenCalled();
      expect(storage.presignUpload).not.toHaveBeenCalled();
    });
  });

  describe('completeUpload', () => {
    const uploadKey = uploadKeyFor(meetingId, fileId);
    const prefix = fileKeyPrefix(meetingId, fileId);

    /** The key the service copied the upload to (a new one per attempt). */
    const copiedKey = () => storage.copy.mock.calls[0]?.[1] as string;

    /** The happy path; `detected` is what the content turns out to be. */
    function uploadArrived({ detected }: { detected?: string } = { detected: 'application/pdf' }) {
      prisma.meetingFile.findFirst.mockResolvedValue(pendingFile);
      storage.head.mockResolvedValue({ size: 5_000_000, contentType: 'application/pdf' });
      storage.copy.mockResolvedValue(undefined);
      storage.detectMimeType.mockResolvedValue(detected);
      storage.delete.mockResolvedValue(undefined);
      prisma.meetingFile.updateMany.mockResolvedValue({ count: 1 });
      prisma.meetingFile.deleteMany.mockResolvedValue({ count: 1 });
      prisma.meetingFile.findUnique.mockResolvedValue(uploadedFile);
    }

    async function rejection(promise: Promise<unknown>) {
      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HttpException);
      return {
        status: (error as HttpException).getStatus(),
        body: (error as HttpException).getResponse(),
      };
    }

    it('copies the upload to a new key, checks the copy, then marks it uploaded', async () => {
      uploadArrived();

      const result = await service.completeUpload(bob, meetingId, fileId);

      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: fileId, meetingId, uploaderId: bob.id } }),
      );
      expect(storage.head).toHaveBeenNthCalledWith(1, uploadKey);
      expect(storage.copy).toHaveBeenCalledWith(uploadKey, expect.stringContaining(prefix));
      expect(copiedKey()).not.toBe(pendingFile.storageKey);
      // The checks read the copy, never the upload key a reused policy could overwrite.
      expect(storage.head).toHaveBeenNthCalledWith(2, copiedKey());
      expect(storage.detectMimeType).toHaveBeenCalledWith(copiedKey());
      expect(storage.readFirstBytes).not.toHaveBeenCalled();
      expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
        where: { id: fileId, uploadStatus: 'pending' },
        data: {
          uploadStatus: 'uploaded',
          uploadedAt: expect.any(Date) as unknown,
          storageKey: copiedKey(),
        },
      });
      expect(storage.delete).toHaveBeenCalledWith([uploadKey]);
      expect(storage.copy.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.meetingFile.updateMany.mock.invocationCallOrder[0] ?? 0,
      );
      expect(result).toEqual(toFileDto(uploadedFile, true));
      // The preview job starts in the background, without delaying the response.
      expect(previews.kick).toHaveBeenCalledTimes(1);
    });

    it('accepts UTF-8 text without magic bytes for a .md file', async () => {
      uploadArrived({ detected: undefined });
      prisma.meetingFile.findFirst.mockResolvedValue({
        ...pendingFile,
        originalName: 'notes.md',
        mimeType: 'text/markdown',
      });
      storage.readFirstBytes.mockResolvedValue(Buffer.from('# Заметки'));

      await service.completeUpload(bob, meetingId, fileId);

      expect(storage.readFirstBytes).toHaveBeenCalledWith(copiedKey(), 64 * 1024);
      expect(prisma.meetingFile.updateMany).toHaveBeenCalled();
    });

    it.each([
      ['an executable named .pdf', 'application/x-msdownload', 415, 'unsupportedType'],
      ['content without a known type', undefined, 415, 'unsupportedType'],
      ['a PNG named .pdf', 'image/png', 422, 'typeMismatch'],
    ])('rejects %s and removes its objects and row', async (_case, detected, status, code) => {
      uploadArrived({ detected });
      storage.readFirstBytes.mockResolvedValue(Buffer.from([0, 1, 2]));

      await expect(rejection(service.completeUpload(bob, meetingId, fileId))).resolves.toEqual({
        status,
        body: expect.objectContaining({ code }) as unknown,
      });
      expect(storage.delete).toHaveBeenCalledWith([copiedKey(), uploadKey]);
      expect(prisma.meetingFile.deleteMany).toHaveBeenCalledWith({
        where: { id: fileId, uploadStatus: 'pending' },
      });
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('rejects a copy of another size as uploadIncomplete, removing only the copy', async () => {
      uploadArrived();
      storage.head
        .mockResolvedValueOnce({ size: 5_000_000, contentType: 'application/pdf' })
        .mockResolvedValueOnce({ size: 4_000_000, contentType: 'application/pdf' });

      await expect(
        rejection(service.completeUpload(bob, meetingId, fileId)),
      ).resolves.toMatchObject({ status: 409, body: { code: 'uploadIncomplete' } });
      expect(storage.detectMimeType).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledWith([copiedKey()]);
      expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects a file over the limit of its kind as fileTooLarge', async () => {
      const size = 100 * 1024 ** 2 + 1;
      uploadArrived();
      prisma.meetingFile.findFirst.mockResolvedValue({ ...pendingFile, size: BigInt(size) });
      storage.head.mockResolvedValue({ size, contentType: 'application/pdf' });

      await expect(
        rejection(service.completeUpload(bob, meetingId, fileId)),
      ).resolves.toMatchObject({ status: 413, body: { code: 'fileTooLarge' } });
      expect(prisma.meetingFile.deleteMany).toHaveBeenCalled();
    });

    it('keeps the row for the sweeper when a rejected file’s objects cannot be removed', async () => {
      uploadArrived({ detected: 'application/x-msdownload' });
      storage.delete.mockRejectedValue(new Error('storage down'));

      await expect(
        rejection(service.completeUpload(bob, meetingId, fileId)),
      ).resolves.toMatchObject({ status: 415 });
      expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
    });

    it('removes its copy and keeps the row when detection fails', async () => {
      uploadArrived();
      storage.detectMimeType.mockRejectedValue(new Error('timeout'));

      await expect(service.completeUpload(bob, meetingId, fileId)).rejects.toThrow('timeout');
      expect(storage.delete).toHaveBeenCalledWith([copiedKey()]);
      expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('drops its own copy when a concurrent complete marked the file first', async () => {
      uploadArrived();
      prisma.meetingFile.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile, true),
      );
      expect(storage.delete).toHaveBeenCalledWith([copiedKey()]);
      // The winning complete already started the preview.
      expect(previews.kick).not.toHaveBeenCalled();
    });

    it('still succeeds when the upload object cannot be removed', async () => {
      uploadArrived();
      storage.delete.mockRejectedValue(new Error('storage down'));

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile, true),
      );
    });

    it('returns the file when a concurrent complete finished during the copy', async () => {
      uploadArrived();
      storage.copy.mockRejectedValue(new Error('NoSuchKey'));

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile, true),
      );
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('rethrows a copy error when the file is still pending', async () => {
      uploadArrived();
      storage.copy.mockRejectedValue(new Error('storage down'));
      prisma.meetingFile.findUnique.mockResolvedValue(pendingFile);

      await expect(service.completeUpload(bob, meetingId, fileId)).rejects.toThrow('storage down');
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('is idempotent for an already uploaded file', async () => {
      prisma.meetingFile.findFirst.mockResolvedValue(uploadedFile);

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile, true),
      );
      expect(storage.head).not.toHaveBeenCalled();
      expect(storage.copy).not.toHaveBeenCalled();
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', null],
      ['of another size', { size: 4_999_999, contentType: 'application/pdf' }],
    ])(
      'returns 409 uploadIncomplete when the upload is %s, keeping the row',
      async (_c, object) => {
        prisma.meetingFile.findFirst.mockResolvedValue(pendingFile);
        storage.head.mockResolvedValue(object);

        await expect(
          rejection(service.completeUpload(bob, meetingId, fileId)),
        ).resolves.toMatchObject({ status: 409, body: { code: 'uploadIncomplete' } });
        expect(storage.copy).not.toHaveBeenCalled();
        expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
      },
    );

    it('returns 404 when the file is not the user’s pending upload', async () => {
      prisma.meetingFile.findFirst.mockResolvedValue(null);

      await expect(service.completeUpload(alice, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns 404 for a malformed file id without querying', async () => {
      await expect(service.completeUpload(bob, meetingId, 'nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });

    it('returns 404 to an outsider', async () => {
      await expect(service.completeUpload(carol, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('removeAbandonedUploads', () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    const stale = [
      { id: fileId, meetingId, storageKey: `${fileKeyPrefix(meetingId, fileId)}initial` },
      { id: 'f2', meetingId: 'm2', storageKey: 'meetings/m2/files/f2' },
    ];

    it('waits far longer than any realistic upload (24 hours)', () => {
      expect(ABANDONED_AFTER_MS).toBe(24 * 60 * 60 * 1000);
    });

    it('removes stale pending rows first, then all their objects', async () => {
      prisma.$queryRaw.mockResolvedValue(stale);
      storage.listKeys.mockImplementation((prefix: string) =>
        Promise.resolve(prefix === fileKeyPrefix(meetingId, fileId) ? [`${prefix}crashed`] : []),
      );
      storage.delete.mockResolvedValue(undefined);

      await expect(service.removeAbandonedUploads(now)).resolves.toBe(2);

      const [strings, ...values] = prisma.$queryRaw.mock.calls[0] as [string[], ...unknown[]];
      const sql = strings.join('?');
      expect(sql).toMatch(/DELETE FROM meeting_files/);
      expect(sql).toMatch(/upload_status = 'pending'/);
      expect(sql).toMatch(/SKIP LOCKED/);
      expect(values).toContainEqual(new Date(now.getTime() - ABANDONED_AFTER_MS));
      expect(storage.delete).toHaveBeenCalledWith([
        uploadKeyFor(meetingId, fileId),
        stale[0]!.storageKey,
        `${fileKeyPrefix(meetingId, fileId)}crashed`,
        'meetings/m2/uploads/f2',
        'meetings/m2/files/f2',
      ]);
      expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        storage.delete.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('does nothing more when no upload is abandoned', async () => {
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(service.removeAbandonedUploads(now)).resolves.toBe(0);
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('still reports the removed rows when storage fails', async () => {
      prisma.$queryRaw.mockResolvedValue(stale);
      storage.listKeys.mockResolvedValue([]);
      storage.delete.mockRejectedValue(new Error('storage down'));

      await expect(service.removeAbandonedUploads(now)).resolves.toBe(2);
    });
  });

  describe('list', () => {
    it.each([
      ['owner', alice, true],
      ['uploader', bob, true],
      ['another participant', dave, false],
    ])('returns uploaded files, newest first, to the %s', async (_role, user, canDelete) => {
      prisma.meetingFile.findMany.mockResolvedValue([uploadedFile]);

      const result = await service.list(user, meetingId);

      expect(prisma.meetingFile.findMany).toHaveBeenCalledWith({
        where: { meetingId, uploadStatus: 'uploaded' },
        include: { uploader: { select: { id: true, email: true } } },
        orderBy: { uploadedAt: 'desc' },
      });
      expect(result).toEqual([toFileDto(uploadedFile, canDelete)]);
    });

    it('returns 404 to an outsider', async () => {
      await expect(service.list(carol, meetingId)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.meetingFile.findMany).not.toHaveBeenCalled();
    });

    it('signs preview and thumbnail URLs for files whose preview is ready, and only for them', async () => {
      const ready = { ...readyFile, id: 'ready' };
      prisma.meetingFile.findMany.mockResolvedValue([
        ready,
        { ...uploadedFile, id: 'unsupported', previewState: 'unsupported' as const },
        { ...uploadedFile, id: 'failed', previewState: 'failed' as const },
        uploadedFile,
      ]);
      storage.presignDownload.mockImplementation((key: string) =>
        Promise.resolve(`http://s3/${key}?sig`),
      );

      const result = await service.list(bob, meetingId);

      expect(result.map((f) => [f.previewState, f.previewUrl, f.thumbnailUrl])).toEqual([
        ['ready', `http://s3/${previewKey}?sig`, `http://s3/${thumbnailKey}?sig`],
        ['unsupported', null, null],
        ['failed', null, null],
        ['pending', null, null],
      ]);
      expect(storage.presignDownload).toHaveBeenCalledTimes(2);
      const signed = {
        contentType: 'image/webp',
        inline: true,
        expiresIn: 3600,
        signingDate: expect.any(Date) as Date,
        cacheControl: 'private, max-age=3600, immutable',
      };
      expect(storage.presignDownload).toHaveBeenCalledWith(previewKey, {
        ...signed,
        fileName: 'Отчёт.pdf.webp',
      });
      expect(storage.presignDownload).toHaveBeenCalledWith(thumbnailKey, {
        ...signed,
        fileName: 'Отчёт.pdf-thumbnail.webp',
      });
    });

    it('uses the preview as the thumbnail of a preview made before thumbnails existed', async () => {
      prisma.meetingFile.findMany.mockResolvedValue([{ ...readyFile, previewThumbnailKey: null }]);
      storage.presignDownload.mockResolvedValue('http://s3/preview?sig');

      const [file] = await service.list(bob, meetingId);

      expect(file).toMatchObject({
        previewUrl: 'http://s3/preview?sig',
        thumbnailUrl: 'http://s3/preview?sig',
      });
      expect(storage.presignDownload).toHaveBeenCalledTimes(1);
    });

    it('signs with the start of a 15-minute window, so URLs stay the same within it', async () => {
      vi.useFakeTimers();
      try {
        prisma.meetingFile.findMany.mockResolvedValue([readyFile]);
        storage.presignDownload.mockResolvedValue('http://s3/preview?sig');
        const signingDates = async () => {
          storage.presignDownload.mockClear();
          await service.list(bob, meetingId);
          return (storage.presignDownload.mock.calls as [string, { signingDate: Date }][]).map(
            ([, params]) => params.signingDate.toISOString(),
          );
        };

        vi.setSystemTime(new Date('2026-12-19T10:16:05.000Z'));
        const first = await signingDates();
        vi.setSystemTime(new Date('2026-12-19T10:29:59.000Z'));
        const sameWindow = await signingDates();
        vi.setSystemTime(new Date('2026-12-19T10:30:00.000Z'));
        const nextWindow = await signingDates();

        expect(first).toEqual(['2026-12-19T10:15:00.000Z', '2026-12-19T10:15:00.000Z']);
        expect(sameWindow).toEqual(first);
        expect(nextWindow).toEqual(['2026-12-19T10:30:00.000Z', '2026-12-19T10:30:00.000Z']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('previewUrl', () => {
    it.each([
      ['owner', alice],
      ['participant', dave],
    ])('returns a presigned URL of a ready preview to the %s', async (_role, user) => {
      prisma.meetingFile.findFirst.mockResolvedValue(readyFile);
      storage.presignDownload.mockResolvedValue('http://s3/preview?sig');

      await expect(service.previewUrl(user, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/preview?sig',
      });
      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith({
        where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
      });
    });

    it.each(['pending', 'unsupported', 'failed'] as const)(
      'returns 404 when the preview is %s',
      async (previewState) => {
        prisma.meetingFile.findFirst.mockResolvedValue({ ...uploadedFile, previewState });

        await expect(service.previewUrl(bob, meetingId, fileId)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect(storage.presignDownload).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a deleted or missing file', fileId],
      ['a malformed id', 'nope'],
    ])('returns 404 for %s', async (_case, id) => {
      prisma.meetingFile.findFirst.mockResolvedValue(null);

      await expect(service.previewUrl(bob, meetingId, id)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('returns 404 to an outsider without looking for the file', async () => {
      await expect(service.previewUrl(carol, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    function fileExists(
      file: Omit<typeof uploadedFile, 'previewKey' | 'previewThumbnailKey'> & {
        previewKey: string | null;
        previewThumbnailKey: string | null;
      } = uploadedFile,
    ) {
      prisma.meetingFile.findFirst.mockResolvedValue(file);
      prisma.meetingFile.deleteMany.mockResolvedValue({ count: 1 });
      storage.listKeys.mockResolvedValue([uploadedFile.storageKey]);
      storage.delete.mockResolvedValue(undefined);
    }

    it.each([
      ['uploader', bob],
      ['meeting owner', alice],
    ])('lets the %s delete: the row first, then the objects', async (_role, user) => {
      fileExists({ ...uploadedFile, previewKey, previewThumbnailKey: thumbnailKey });

      await expect(service.remove(user, meetingId, fileId)).resolves.toBeUndefined();

      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith({
        where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
      });
      expect(prisma.meetingFile.deleteMany).toHaveBeenCalledWith({ where: { id: fileId } });
      expect(storage.listKeys).toHaveBeenCalledWith(fileKeyPrefix(meetingId, fileId));
      expect(storage.delete).toHaveBeenCalledWith([
        uploadedFile.storageKey,
        uploadKeyFor(meetingId, fileId),
        previewKey,
        thumbnailKey,
      ]);
      expect(prisma.meetingFile.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        storage.delete.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('returns 403 forbidden to another participant and deletes nothing', async () => {
      fileExists();

      const error = await service.remove(dave, meetingId, fileId).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(403);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'forbidden' });
      expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('returns 404 to an outsider without looking for the file', async () => {
      await expect(service.remove(carol, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });

    it.each([
      ['a missing or pending file', fileId],
      ['a malformed id', 'nope'],
    ])('returns 404 for %s', async (_case, id) => {
      prisma.meetingFile.findFirst.mockResolvedValue(null);

      await expect(service.remove(alice, meetingId, id)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.meetingFile.deleteMany).not.toHaveBeenCalled();
    });

    it('returns 404 when a concurrent delete removed the row first', async () => {
      fileExists();
      prisma.meetingFile.deleteMany.mockResolvedValue({ count: 0 });

      await expect(service.remove(bob, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('succeeds when storage fails after the row is gone', async () => {
      fileExists();
      storage.listKeys.mockRejectedValue(new Error('storage down'));
      storage.delete.mockRejectedValue(new Error('storage down'));

      await expect(service.remove(bob, meetingId, fileId)).resolves.toBeUndefined();
      expect(storage.delete).toHaveBeenCalledWith([
        uploadedFile.storageKey,
        uploadKeyFor(meetingId, fileId),
        previewKeyFor(meetingId, fileId),
        thumbnailKeyFor(meetingId, fileId),
      ]);
    });

    it('removes the preview keys even when the row has not recorded them yet', async () => {
      // A preview job may store the images after the row was read for deletion.
      fileExists({ ...uploadedFile, previewKey: null, previewThumbnailKey: null });

      await service.remove(bob, meetingId, fileId);

      expect(storage.delete).toHaveBeenCalledWith(
        expect.arrayContaining([
          previewKeyFor(meetingId, fileId),
          thumbnailKeyFor(meetingId, fileId),
        ]),
      );
    });
  });

  describe('deleteAllForMeeting', () => {
    it('removes everything under the meeting prefix', async () => {
      storage.deletePrefix.mockResolvedValue(undefined);

      await service.deleteAllForMeeting(meetingId);

      expect(storage.deletePrefix).toHaveBeenCalledWith(`meetings/${meetingId}/`);
    });

    it('fails when storage fails, so the meeting is not deleted', async () => {
      storage.deletePrefix.mockRejectedValue(new Error('storage down'));

      await expect(service.deleteAllForMeeting(meetingId)).rejects.toThrow('storage down');
    });
  });

  describe('downloadUrl', () => {
    it.each([
      ['owner', alice],
      ['participant', bob],
    ])('returns a presigned URL with the original name to the %s', async (_role, user) => {
      prisma.meetingFile.findFirst.mockResolvedValue(uploadedFile);
      storage.presignDownload.mockResolvedValue('http://s3/signed');

      await expect(service.downloadUrl(user, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/signed',
      });
      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith({
        where: { id: fileId, meetingId, uploadStatus: 'uploaded' },
      });
      expect(storage.presignDownload).toHaveBeenCalledWith(uploadedFile.storageKey, {
        fileName: 'Отчёт.pdf',
        contentType: 'application/pdf',
        expiresIn: 300,
      });
    });

    it('returns 404 for a file that is missing or not uploaded yet', async () => {
      prisma.meetingFile.findFirst.mockResolvedValue(null);

      await expect(service.downloadUrl(alice, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(storage.presignDownload).not.toHaveBeenCalled();
    });

    it('returns 404 to an outsider', async () => {
      await expect(service.downloadUrl(carol, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('playbackUrl', () => {
    const recording = {
      ...uploadedFile,
      kind: 'recording' as const,
      originalName: 'call.mp4',
      mimeType: 'video/mp4',
    };

    it.each([
      ['owner', alice],
      ['participant', bob],
    ])('returns an inline, long-lived URL of a recording to the %s', async (_role, user) => {
      prisma.meetingFile.findFirst.mockResolvedValue(recording);
      storage.presignDownload.mockResolvedValue('http://s3/play');

      await expect(service.playbackUrl(user, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/play',
      });
      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith({
        where: { id: fileId, meetingId, uploadStatus: 'uploaded', kind: 'recording' },
      });
      expect(storage.presignDownload).toHaveBeenCalledWith(recording.storageKey, {
        fileName: 'call.mp4',
        contentType: 'video/mp4',
        inline: true,
        expiresIn: 4 * 60 * 60,
      });
    });

    it('returns 404 for a document or a missing file', async () => {
      prisma.meetingFile.findFirst.mockResolvedValue(null);

      await expect(service.playbackUrl(alice, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(storage.presignDownload).not.toHaveBeenCalled();
    });

    it('returns 404 for a malformed file id', async () => {
      await expect(service.playbackUrl(alice, meetingId, 'nope')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });

    it('returns 404 to an outsider', async () => {
      await expect(service.playbackUrl(carol, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meetingFile.findFirst).not.toHaveBeenCalled();
    });
  });
});
