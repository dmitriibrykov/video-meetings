import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import type { Meeting, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreateMeetingDto } from './meetings.schemas.js';

export type { Meeting };

const uuid = z.uuid();

/** A user sees the meetings they own and the ones they are invited to. */
const visibleTo = (user: AuthUser): Prisma.MeetingWhereInput => ({
  OR: [{ ownerId: user.id }, { participants: { has: user.email } }],
});

@Injectable()
export class MeetingsService {
  constructor(private readonly prisma: PrismaService) {}

  create(user: AuthUser, dto: CreateMeetingDto): Promise<Meeting> {
    return this.prisma.meeting.create({
      data: {
        title: dto.title,
        date: dto.date,
        participants: dto.participants,
        ownerId: user.id,
      },
    });
  }

  findAllForUser(user: AuthUser): Promise<Meeting[]> {
    return this.prisma.meeting.findMany({ where: visibleTo(user), orderBy: { date: 'asc' } });
  }

  async findOneForUser(user: AuthUser, id: string): Promise<Meeting> {
    // A malformed id cannot exist; the uuid column would reject it with a database error.
    const meeting = uuid.safeParse(id).success
      ? await this.prisma.meeting.findFirst({ where: { id, ...visibleTo(user) } })
      : null;

    // Same 404 for "missing" and "not yours", so ids of other users' meetings are not revealed.
    if (!meeting) {
      throw new NotFoundException('Meeting not found');
    }
    return meeting;
  }
}
