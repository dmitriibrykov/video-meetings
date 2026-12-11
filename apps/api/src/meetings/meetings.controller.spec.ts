import { HttpStatus, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { MeetingsController } from './meetings.controller.js';
import { MeetingsService } from './meetings.service.js';

const alice = { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.com' };

const meeting = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Sprint planning',
  date: new Date('2027-01-15T10:00:00.000Z'),
  participants: ['bob@example.com'],
  ownerId: alice.id,
  createdAt: new Date('2026-12-11T09:00:00.000Z'),
  updatedAt: new Date('2026-12-11T09:00:00.000Z'),
};

describe('MeetingsController', () => {
  let meetingsController: MeetingsController;

  const meetingsService = {
    create: vi.fn(),
    findAllForUser: vi.fn(),
    findOneForUser: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [MeetingsController],
      providers: [{ provide: MeetingsService, useValue: meetingsService }],
    })
      // The guard itself is covered by jwt-auth.guard.spec.ts.
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    meetingsController = moduleRef.get(MeetingsController);
  });

  it('protects every route with JwtAuthGuard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, MeetingsController) as unknown[];
    expect(guards).toContain(JwtAuthGuard);
  });

  describe('create', () => {
    const dto = {
      title: 'Sprint planning',
      date: new Date('2027-01-15T10:00:00.000Z'),
      participants: ['bob@example.com'],
    };

    it('creates the meeting for the current user and returns it', async () => {
      meetingsService.create.mockResolvedValue(meeting);

      const result = await meetingsController.create(alice, dto);

      expect(meetingsService.create).toHaveBeenCalledWith(alice, dto);
      expect(result).toEqual(meeting);
    });

    it('responds with 201 Created', () => {
      const code = Reflect.getMetadata(
        HTTP_CODE_METADATA,
        Reflect.get(MeetingsController.prototype, 'create') as object,
      ) as number | undefined;
      expect(code ?? HttpStatus.CREATED).toBe(HttpStatus.CREATED);
    });
  });

  describe('findAll', () => {
    it("returns the current user's meetings", async () => {
      meetingsService.findAllForUser.mockResolvedValue([meeting]);

      const result = await meetingsController.findAll(alice);

      expect(meetingsService.findAllForUser).toHaveBeenCalledWith(alice);
      expect(result).toEqual([meeting]);
    });
  });

  describe('findOne', () => {
    it('returns the meeting by id for the current user', async () => {
      meetingsService.findOneForUser.mockResolvedValue(meeting);

      const result = await meetingsController.findOne(alice, meeting.id);

      expect(meetingsService.findOneForUser).toHaveBeenCalledWith(alice, meeting.id);
      expect(result).toEqual(meeting);
    });

    it('propagates NotFoundException', async () => {
      meetingsService.findOneForUser.mockRejectedValue(new NotFoundException());

      await expect(meetingsController.findOne(alice, 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
