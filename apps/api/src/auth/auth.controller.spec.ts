import { ConflictException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Test } from '@nestjs/testing';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

describe('AuthController', () => {
  let authController: AuthController;

  const authService = {
    register: vi.fn(),
    login: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    }).compile();

    authController = moduleRef.get(AuthController);
  });

  describe('register', () => {
    it('passes email and password to AuthService.register and returns the token', async () => {
      authService.register.mockResolvedValue({ accessToken: 'signed.jwt.token' });

      const result = await authController.register({
        email: 'bob@example.com',
        password: 'password1',
      });

      expect(authService.register).toHaveBeenCalledWith({
        email: 'bob@example.com',
        password: 'password1',
      });
      expect(result).toEqual({ accessToken: 'signed.jwt.token' });
    });

    it('propagates ConflictException for an already registered email', async () => {
      authService.register.mockRejectedValue(new ConflictException());

      await expect(
        authController.register({ email: 'alice@example.com', password: 'password1' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('responds with 201 Created', () => {
      // Nest's default for POST; asserting it guards against an accidental @HttpCode change.
      const code = Reflect.getMetadata(
        HTTP_CODE_METADATA,
        Reflect.get(AuthController.prototype, 'register') as object,
      ) as number | undefined;
      expect(code ?? HttpStatus.CREATED).toBe(HttpStatus.CREATED);
    });
  });

  describe('login', () => {
    it('passes email and password to AuthService.login and returns the token', async () => {
      authService.login.mockResolvedValue({ accessToken: 'signed.jwt.token' });

      const result = await authController.login({
        email: 'alice@example.com',
        password: 'secret123',
      });

      expect(authService.login).toHaveBeenCalledWith({
        email: 'alice@example.com',
        password: 'secret123',
      });
      expect(result).toEqual({ accessToken: 'signed.jwt.token' });
    });

    it('propagates UnauthorizedException for invalid credentials', async () => {
      authService.login.mockRejectedValue(new UnauthorizedException());

      await expect(
        authController.login({ email: 'alice@example.com', password: 'wrong-password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('responds with 200 OK (login does not create a resource)', () => {
      const code = Reflect.getMetadata(
        HTTP_CODE_METADATA,
        Reflect.get(AuthController.prototype, 'login') as object,
      ) as number | undefined;
      expect(code).toBe(HttpStatus.OK);
    });
  });
});
