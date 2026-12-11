import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Runs against the real database from DATABASE_URL (npm run db:up + prisma migrate).
describe('Auth (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let jwt: JwtService;
  const email = `e2e-${randomUUID()}@example.com`;
  const password = 'password123';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    jwt = app.get(JwtService);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email } });
    await app.close();
  });

  describe('POST /auth/register', () => {
    it('creates a user and returns a JWT for it', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: email.toUpperCase(), password })
        .expect(201);

      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.passwordHash).not.toBe(password);
      const payload = await jwt.verifyAsync<{ sub: string; email: string }>(
        (res.body as { accessToken: string }).accessToken,
      );
      expect(payload).toMatchObject({ sub: user.id, email });
    });

    it('returns 409 when the email is already registered', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .send({ email, password })
        .expect(409);
    });

    it.each([
      { email: 'not-an-email', password },
      { email: `other-${randomUUID()}@example.com`, password: 'short' },
      { password },
      {},
    ])('returns 400 for invalid input %o', async (body) => {
      await request(app.getHttpServer()).post('/auth/register').send(body).expect(400);
    });
  });

  describe('POST /auth/login', () => {
    it('returns 200 and a JWT for valid credentials', async () => {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email, password })
        .expect(200);

      const payload = await jwt.verifyAsync<{ email: string }>(
        (res.body as { accessToken: string }).accessToken,
      );
      expect(payload.email).toBe(email);
    });

    it('returns 401 for a wrong password', () => {
      return request(app.getHttpServer())
        .post('/auth/login')
        .send({ email, password: 'wrong-password' })
        .expect(401);
    });

    it('returns 401 for an unknown email', () => {
      return request(app.getHttpServer())
        .post('/auth/login')
        .send({ email: `nobody-${randomUUID()}@example.com`, password })
        .expect(401);
    });

    it('returns 400 for invalid input', () => {
      return request(app.getHttpServer()).post('/auth/login').send({ email }).expect(400);
    });
  });
});
