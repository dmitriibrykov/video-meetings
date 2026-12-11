import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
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

// The user can see a meeting they own or one they are invited to.
const visibleTo = (user: typeof alice) => ({
  OR: [{ ownerId: user.id }, { participants: { has: user.email } }],
});

describe('MeetingsService', () => {
  let meetingsService: MeetingsService;

  const prisma = {
    meeting: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const moduleRef = await Test.createTestingModule({
      providers: [MeetingsService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    meetingsService = moduleRef.get(MeetingsService);
  });

  describe('create', () => {
    it('stores the meeting with the current user as owner and returns it', async () => {
      prisma.meeting.create.mockResolvedValue(meeting);

      const result = await meetingsService.create(alice, {
        title: 'Sprint planning',
        date: new Date('2027-01-15T10:00:00.000Z'),
        participants: ['bob@example.com'],
      });

      expect(prisma.meeting.create).toHaveBeenCalledWith({
        data: {
          title: 'Sprint planning',
          date: new Date('2027-01-15T10:00:00.000Z'),
          participants: ['bob@example.com'],
          ownerId: alice.id,
        },
      });
      expect(result).toEqual(meeting);
    });
  });

  describe('findAllForUser', () => {
    it('returns meetings the user owns or participates in, ordered by date', async () => {
      prisma.meeting.findMany.mockResolvedValue([meeting]);

      const result = await meetingsService.findAllForUser(alice);

      expect(prisma.meeting.findMany).toHaveBeenCalledWith({
        where: visibleTo(alice),
        orderBy: { date: 'asc' },
      });
      expect(result).toEqual([meeting]);
    });

    it('returns an empty list when the user has no meetings', async () => {
      prisma.meeting.findMany.mockResolvedValue([]);

      await expect(meetingsService.findAllForUser(alice)).resolves.toEqual([]);
    });
  });

  describe('findOneForUser', () => {
    it('returns the meeting when the user can see it', async () => {
      prisma.meeting.findFirst.mockResolvedValue(meeting);

      const result = await meetingsService.findOneForUser(alice, meeting.id);

      expect(prisma.meeting.findFirst).toHaveBeenCalledWith({
        where: { id: meeting.id, ...visibleTo(alice) },
      });
      expect(result).toEqual(meeting);
    });

    it('throws NotFoundException when the meeting does not exist or is not visible', async () => {
      prisma.meeting.findFirst.mockResolvedValue(null);

      await expect(
        meetingsService.findOneForUser(alice, '33333333-3333-4333-8333-333333333333'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('throws NotFoundException for a malformed id without querying the database', async () => {
      await expect(meetingsService.findOneForUser(alice, 'not-a-uuid')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.meeting.findFirst).not.toHaveBeenCalled();
    });
  });
});
