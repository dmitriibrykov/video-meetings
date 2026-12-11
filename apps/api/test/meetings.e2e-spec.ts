import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

interface MeetingBody {
  id: string;
  title: string;
  date: string;
  participants: string[];
  ownerId: string;
}

// Runs against the real database from DATABASE_URL (npm run db:up + prisma migrate).
describe('Meetings (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  const runId = randomUUID();
  const aliceEmail = `e2e-alice-${runId}@example.com`;
  const bobEmail = `e2e-bob-${runId}@example.com`;
  const carolEmail = `e2e-carol-${runId}@example.com`;
  const password = 'password123';
  let aliceToken: string;
  let bobToken: string;
  let carolToken: string;

  async function register(email: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password })
      .expect(201);
    return (res.body as { accessToken: string }).accessToken;
  }

  function createMeeting(token: string, body: object) {
    return request(app.getHttpServer())
      .post('/meetings')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);

    aliceToken = await register(aliceEmail);
    bobToken = await register(bobEmail);
    carolToken = await register(carolEmail);
  });

  afterAll(async () => {
    const emails = [aliceEmail, bobEmail, carolEmail];
    await prisma.meeting.deleteMany({ where: { owner: { email: { in: emails } } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  });

  describe('authentication', () => {
    it.each([
      ['POST', '/meetings'],
      ['GET', '/meetings'],
      ['GET', `/meetings/${randomUUID()}`],
    ])('%s %s returns 401 without a token', async (method, path) => {
      const server = request(app.getHttpServer());
      const req = method === 'POST' ? server.post(path).send({}) : server.get(path);
      await req.expect(401);
    });

    it('returns 401 for an invalid token', () => {
      return request(app.getHttpServer())
        .get('/meetings')
        .set('Authorization', 'Bearer not.a.jwt')
        .expect(401);
    });
  });

  describe('POST /meetings', () => {
    it('creates a meeting owned by the current user', async () => {
      const res = await createMeeting(aliceToken, {
        title: 'Sprint planning',
        date: '2027-01-15T10:00:00.000Z',
        participants: [bobEmail.toUpperCase()],
      }).expect(201);

      const body = res.body as MeetingBody;
      const alice = await prisma.user.findUniqueOrThrow({ where: { email: aliceEmail } });
      expect(body).toMatchObject({
        title: 'Sprint planning',
        date: '2027-01-15T10:00:00.000Z',
        participants: [bobEmail],
        ownerId: alice.id,
      });
      expect(body.id).toEqual(expect.any(String));

      const stored = await prisma.meeting.findUniqueOrThrow({ where: { id: body.id } });
      expect(stored.ownerId).toBe(alice.id);
    });

    it.each([
      {},
      { date: '2027-01-15T10:00:00.000Z', participants: [] },
      { title: 'No date', participants: [] },
      { title: 'Bad date', date: 'tomorrow', participants: [] },
      { title: 'No participants', date: '2027-01-15T10:00:00.000Z' },
      { title: 'Bad email', date: '2027-01-15T10:00:00.000Z', participants: ['nope'] },
    ])('returns 400 for invalid input %o', async (body) => {
      await createMeeting(aliceToken, body).expect(400);
    });
  });

  describe('GET /meetings', () => {
    let ownedId: string;
    let invitedId: string;
    let foreignId: string;

    beforeAll(async () => {
      ownedId = (
        (
          await createMeeting(aliceToken, {
            title: 'Alice later',
            date: '2027-03-01T10:00:00.000Z',
            participants: [],
          }).expect(201)
        ).body as MeetingBody
      ).id;
      invitedId = (
        (
          await createMeeting(bobToken, {
            title: 'Bob invites Alice',
            date: '2027-02-01T10:00:00.000Z',
            participants: [aliceEmail],
          }).expect(201)
        ).body as MeetingBody
      ).id;
      foreignId = (
        (
          await createMeeting(carolToken, {
            title: 'Carol alone',
            date: '2027-02-15T10:00:00.000Z',
            participants: [],
          }).expect(201)
        ).body as MeetingBody
      ).id;
    });

    it('returns meetings the user owns or is invited to, ordered by date', async () => {
      const res = await request(app.getHttpServer())
        .get('/meetings')
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      const meetings = res.body as MeetingBody[];
      const ids = meetings.map((m) => m.id);
      expect(ids).toContain(ownedId);
      expect(ids).toContain(invitedId);
      expect(ids).not.toContain(foreignId);

      const dates = meetings.map((m) => m.date);
      expect(dates).toEqual([...dates].sort());
    });

    it("does not return other users' meetings", async () => {
      const res = await request(app.getHttpServer())
        .get('/meetings')
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(200);

      const ids = (res.body as MeetingBody[]).map((m) => m.id);
      expect(ids).toEqual([foreignId]);
    });
  });

  describe('GET /meetings/:id', () => {
    let meeting: MeetingBody;

    beforeAll(async () => {
      meeting = (
        await createMeeting(aliceToken, {
          title: 'One-on-one',
          date: '2027-04-01T10:00:00.000Z',
          participants: [bobEmail],
        }).expect(201)
      ).body as MeetingBody;
    });

    it('returns the meeting to its owner', async () => {
      const res = await request(app.getHttpServer())
        .get(`/meetings/${meeting.id}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(200);

      expect(res.body).toEqual(meeting);
    });

    it('returns the meeting to a participant', async () => {
      const res = await request(app.getHttpServer())
        .get(`/meetings/${meeting.id}`)
        .set('Authorization', `Bearer ${bobToken}`)
        .expect(200);

      expect((res.body as MeetingBody).id).toBe(meeting.id);
    });

    it('returns 404 to a user who is neither owner nor participant', () => {
      return request(app.getHttpServer())
        .get(`/meetings/${meeting.id}`)
        .set('Authorization', `Bearer ${carolToken}`)
        .expect(404);
    });

    it('returns 404 for a meeting that does not exist', () => {
      return request(app.getHttpServer())
        .get(`/meetings/${randomUUID()}`)
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(404);
    });

    it('returns 404 for a malformed id', () => {
      return request(app.getHttpServer())
        .get('/meetings/not-a-uuid')
        .set('Authorization', `Bearer ${aliceToken}`)
        .expect(404);
    });
  });
});
