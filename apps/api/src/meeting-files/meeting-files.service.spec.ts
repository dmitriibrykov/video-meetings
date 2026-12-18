import { HttpException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MeetingsService } from '../meetings/meetings.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StorageService } from '../storage/storage.service.js';
import {
  MeetingFilesService,
  storageKeyFor,
  toFileDto,
  uploadKeyFor,
} from './meeting-files.service.js';

const alice = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' };
const bob = { id: '44444444-4444-4444-8444-444444444444', email: 'bob@example.com' };
const carol = { id: '55555555-5555-4555-8555-555555555555', email: 'carol@example.com' };
const meetingId = '22222222-2222-4222-8222-222222222222';
const fileId = '33333333-3333-4333-8333-333333333333';

const meeting = {
  id: meetingId,
  title: 'Sprint planning',
  date: new Date('2027-01-15T10:00:00.000Z'),
  participants: [bob.email],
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
  storageKey: storageKeyFor(meetingId, fileId),
  kind: 'document' as const,
  uploadStatus: 'pending' as const,
  uploadedAt: null,
  previewState: 'pending' as const,
  previewKey: null,
  previewAttempts: 0,
  previewLeaseUntil: null,
  createdAt: new Date('2026-12-16T10:00:00.000Z'),
  updatedAt: new Date('2026-12-16T10:00:00.000Z'),
};

const uploadedFile = {
  ...pendingFile,
  uploadStatus: 'uploaded' as const,
  uploadedAt: new Date('2026-12-16T10:01:00.000Z'),
};

describe('MeetingFilesService', () => {
  let service: MeetingFilesService;

  const prisma = {
    meetingFile: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const meetings = { findOneForUser: vi.fn() };
  const storage = {
    presignUpload: vi.fn(),
    presignDownload: vi.fn(),
    head: vi.fn(),
    copy: vi.fn(),
    delete: vi.fn(),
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
    meetingVisibleTo(alice, bob);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MeetingFilesService,
        { provide: PrismaService, useValue: prisma },
        { provide: MeetingsService, useValue: meetings },
        { provide: StorageService, useValue: storage },
      ],
    }).compile();

    service = moduleRef.get(MeetingFilesService);
  });

  describe('helpers', () => {
    it('lays out keys under the meeting prefix', () => {
      expect(storageKeyFor('m', 'f')).toBe('meetings/m/files/f');
      expect(uploadKeyFor('m', 'f')).toBe('meetings/m/uploads/f');
    });

    it('maps a row to a DTO with a numeric size', () => {
      expect(toFileDto(uploadedFile)).toEqual({
        id: fileId,
        meetingId,
        name: 'Отчёт.pdf',
        mimeType: 'application/pdf',
        size: 5_000_000,
        kind: 'document',
        previewState: 'pending',
        uploader: { id: bob.id, email: bob.email },
        uploadedAt: uploadedFile.uploadedAt,
        createdAt: uploadedFile.createdAt,
      });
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
        storageKey: `meetings/${meetingId}/files/${data.id}`,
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

    function uploadArrived() {
      prisma.meetingFile.findFirst.mockResolvedValue(pendingFile);
      storage.head.mockResolvedValue({ size: 5_000_000, contentType: 'application/pdf' });
      storage.copy.mockResolvedValue(undefined);
      storage.delete.mockResolvedValue(undefined);
      prisma.meetingFile.updateMany.mockResolvedValue({ count: 1 });
      prisma.meetingFile.findUniqueOrThrow.mockResolvedValue(uploadedFile);
    }

    it('copies the upload to the final key, marks it uploaded, then removes the upload', async () => {
      uploadArrived();

      const result = await service.completeUpload(bob, meetingId, fileId);

      expect(prisma.meetingFile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: fileId, meetingId, uploaderId: bob.id } }),
      );
      expect(storage.head).toHaveBeenCalledWith(uploadKey);
      expect(storage.copy).toHaveBeenCalledWith(uploadKey, pendingFile.storageKey);
      expect(prisma.meetingFile.updateMany).toHaveBeenCalledWith({
        where: { id: fileId, uploadStatus: 'pending' },
        data: { uploadStatus: 'uploaded', uploadedAt: expect.any(Date) as unknown },
      });
      expect(storage.delete).toHaveBeenCalledWith([uploadKey]);
      // The row is only marked uploaded once the final copy exists.
      expect(storage.copy.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.meetingFile.updateMany.mock.invocationCallOrder[0] ?? 0,
      );
      expect(result).toEqual(toFileDto(uploadedFile));
    });

    it('still succeeds when the upload object cannot be removed', async () => {
      uploadArrived();
      storage.delete.mockRejectedValue(new Error('storage down'));

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile),
      );
    });

    it('returns the file when a concurrent complete finished during the copy', async () => {
      uploadArrived();
      storage.copy.mockRejectedValue(new Error('NoSuchKey'));

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile),
      );
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('rethrows a copy error when the file is still pending', async () => {
      uploadArrived();
      storage.copy.mockRejectedValue(new Error('storage down'));
      prisma.meetingFile.findUniqueOrThrow.mockResolvedValue(pendingFile);

      await expect(service.completeUpload(bob, meetingId, fileId)).rejects.toThrow('storage down');
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it('is idempotent for an already uploaded file', async () => {
      prisma.meetingFile.findFirst.mockResolvedValue(uploadedFile);

      await expect(service.completeUpload(bob, meetingId, fileId)).resolves.toEqual(
        toFileDto(uploadedFile),
      );
      expect(storage.head).not.toHaveBeenCalled();
      expect(storage.copy).not.toHaveBeenCalled();
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['missing', null],
      ['of another size', { size: 4_999_999, contentType: 'application/pdf' }],
    ])('returns 409 uploadIncomplete when the object is %s', async (_case, object) => {
      prisma.meetingFile.findFirst.mockResolvedValue(pendingFile);
      storage.head.mockResolvedValue(object);

      const error = await service.completeUpload(bob, meetingId, fileId).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(409);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'uploadIncomplete',
      });
      expect(storage.copy).not.toHaveBeenCalled();
      expect(prisma.meetingFile.updateMany).not.toHaveBeenCalled();
    });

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

  describe('list', () => {
    it.each([
      ['owner', alice],
      ['participant', bob],
    ])('returns uploaded files, newest first, to the %s', async (_role, user) => {
      prisma.meetingFile.findMany.mockResolvedValue([uploadedFile]);

      const result = await service.list(user, meetingId);

      expect(prisma.meetingFile.findMany).toHaveBeenCalledWith({
        where: { meetingId, uploadStatus: 'uploaded' },
        include: { uploader: { select: { id: true, email: true } } },
        orderBy: { uploadedAt: 'desc' },
      });
      expect(result).toEqual([toFileDto(uploadedFile)]);
    });

    it('returns 404 to an outsider', async () => {
      await expect(service.list(carol, meetingId)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.meetingFile.findMany).not.toHaveBeenCalled();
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
});
