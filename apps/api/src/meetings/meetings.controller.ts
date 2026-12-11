import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthUser } from '../auth/auth-user.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { createMeetingSchema, type CreateMeetingDto } from './meetings.schemas.js';
import { MeetingsService, type Meeting } from './meetings.service.js';

@Controller('meetings')
@UseGuards(JwtAuthGuard)
export class MeetingsController {
  constructor(private readonly meetingsService: MeetingsService) {}

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createMeetingSchema }) dto: CreateMeetingDto,
  ): Promise<Meeting> {
    return this.meetingsService.create(user, dto);
  }

  @Get()
  findAll(@CurrentUser() user: AuthUser): Promise<Meeting[]> {
    return this.meetingsService.findAllForUser(user);
  }

  @Get(':id')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<Meeting> {
    return this.meetingsService.findOneForUser(user, id);
  }
}
