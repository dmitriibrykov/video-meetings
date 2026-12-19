import { HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { MeetingFilesController } from './meeting-files.controller.js';
import { MeetingFilesService } from './meeting-files.service.js';

const alice = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' };
const meetingId = '22222222-2222-4222-8222-222222222222';
const fileId = '33333333-3333-4333-8333-333333333333';

const fileDto = {
  id: fileId,
  meetingId,
  name: 'report.pdf',
  mimeType: 'application/pdf',
  size: 5_000_000,
  kind: 'document',
  previewState: 'pending',
  uploader: alice,
  uploadedAt: new Date('2026-12-16T10:01:00.000Z'),
  createdAt: new Date('2026-12-16T10:00:00.000Z'),
  canDelete: true,
};

function httpCodeOf(method: keyof MeetingFilesController): number | undefined {
  return Reflect.getMetadata(
    HTTP_CODE_METADATA,
    Reflect.get(MeetingFilesController.prototype, method) as object,
  ) as number | undefined;
}

describe('MeetingFilesController', () => {
  let controller: MeetingFilesController;

  const files = {
    startUpload: vi.fn(),
    completeUpload: vi.fn(),
    list: vi.fn(),
    downloadUrl: vi.fn(),
    previewUrl: vi.fn(),
    playbackUrl: vi.fn(),
    remove: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [MeetingFilesController],
      providers: [{ provide: MeetingFilesService, useValue: files }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(MeetingFilesController);
  });

  it('protects every route with JwtAuthGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, MeetingFilesController) as unknown[];
    expect(guards).toContain(JwtAuthGuard);
  });

  describe('startUpload', () => {
    const dto = { name: 'report.pdf', size: 5_000_000, mimeType: 'application/pdf' };

    it('starts an upload for the current user and responds with 201', async () => {
      const started = { file: fileDto, upload: { url: 'http://s3', fields: {} } };
      files.startUpload.mockResolvedValue(started);

      await expect(controller.startUpload(alice, meetingId, dto)).resolves.toEqual(started);
      expect(files.startUpload).toHaveBeenCalledWith(alice, meetingId, dto);
      expect(httpCodeOf('startUpload') ?? HttpStatus.CREATED).toBe(HttpStatus.CREATED);
    });

    it('propagates 404 for a meeting the user cannot see', async () => {
      files.startUpload.mockRejectedValue(new NotFoundException());

      await expect(controller.startUpload(alice, meetingId, dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('completeUpload', () => {
    it('completes the upload and responds with 200', async () => {
      files.completeUpload.mockResolvedValue(fileDto);

      await expect(controller.completeUpload(alice, meetingId, fileId)).resolves.toEqual(fileDto);
      expect(files.completeUpload).toHaveBeenCalledWith(alice, meetingId, fileId);
      expect(httpCodeOf('completeUpload')).toBe(HttpStatus.OK);
    });
  });

  describe('list', () => {
    it('returns the meeting files', async () => {
      files.list.mockResolvedValue([fileDto]);

      await expect(controller.list(alice, meetingId)).resolves.toEqual([fileDto]);
      expect(files.list).toHaveBeenCalledWith(alice, meetingId);
    });

    it('propagates 404', async () => {
      files.list.mockRejectedValue(new NotFoundException());

      await expect(controller.list(alice, meetingId)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('download', () => {
    it('returns the presigned download URL', async () => {
      files.downloadUrl.mockResolvedValue({ url: 'http://s3/signed' });

      await expect(controller.download(alice, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/signed',
      });
      expect(files.downloadUrl).toHaveBeenCalledWith(alice, meetingId, fileId);
    });
  });

  describe('playback', () => {
    it('returns the presigned playback URL', async () => {
      files.playbackUrl.mockResolvedValue({ url: 'http://s3/play' });

      await expect(controller.playback(alice, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/play',
      });
      expect(files.playbackUrl).toHaveBeenCalledWith(alice, meetingId, fileId);
    });
  });

  describe('preview', () => {
    it('returns the presigned preview URL', async () => {
      files.previewUrl.mockResolvedValue({ url: 'http://s3/preview' });

      await expect(controller.preview(alice, meetingId, fileId)).resolves.toEqual({
        url: 'http://s3/preview',
      });
      expect(files.previewUrl).toHaveBeenCalledWith(alice, meetingId, fileId);
    });

    it('passes 404 through when there is no preview', async () => {
      files.previewUrl.mockRejectedValue(new NotFoundException());

      await expect(controller.preview(alice, meetingId, fileId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('remove', () => {
    it('deletes the file and responds with 204', async () => {
      files.remove.mockResolvedValue(undefined);

      await expect(controller.remove(alice, meetingId, fileId)).resolves.toBeUndefined();
      expect(files.remove).toHaveBeenCalledWith(alice, meetingId, fileId);
      expect(httpCodeOf('remove')).toBe(HttpStatus.NO_CONTENT);
    });

    it('propagates 403 forbidden', async () => {
      files.remove.mockRejectedValue(new HttpException({ code: 'forbidden' }, 403));

      await expect(controller.remove(alice, meetingId, fileId)).rejects.toBeInstanceOf(
        HttpException,
      );
    });
  });
});
