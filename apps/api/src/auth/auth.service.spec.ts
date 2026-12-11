import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { PasswordHasher } from './password-hasher.service.js';

const existingUser = {
  id: 'user-1',
  email: 'alice@example.com',
  passwordHash: 'hashed:secret123',
};

describe('AuthService', () => {
  let authService: AuthService;

  const usersService = {
    findByEmail: vi.fn(),
    create: vi.fn(),
  };
  const passwordHasher = {
    hash: vi.fn(),
    verify: vi.fn(),
  };
  const jwtService = {
    signAsync: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    passwordHasher.hash.mockImplementation((plain: string) => Promise.resolve(`hashed:${plain}`));
    jwtService.signAsync.mockResolvedValue('signed.jwt.token');

    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UsersService, useValue: usersService },
        { provide: PasswordHasher, useValue: passwordHasher },
        { provide: JwtService, useValue: jwtService },
      ],
    }).compile();

    authService = moduleRef.get(AuthService);
  });

  describe('register', () => {
    it('creates a new user with a hashed password and returns an access token', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.create.mockResolvedValue({
        id: 'user-2',
        email: 'bob@example.com',
        passwordHash: 'hashed:password1',
      });

      const result = await authService.register({
        email: 'bob@example.com',
        password: 'password1',
      });

      expect(passwordHasher.hash).toHaveBeenCalledWith('password1');
      expect(usersService.create).toHaveBeenCalledWith({
        email: 'bob@example.com',
        passwordHash: 'hashed:password1',
      });
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: 'user-2',
        email: 'bob@example.com',
      });
      expect(result).toEqual({ accessToken: 'signed.jwt.token' });
    });

    it('never stores the plain-text password', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.create.mockResolvedValue({
        id: 'user-2',
        email: 'bob@example.com',
        passwordHash: 'hashed:password1',
      });

      await authService.register({ email: 'bob@example.com', password: 'password1' });

      const [createArg] = usersService.create.mock.calls[0] as [Record<string, unknown>];
      expect(Object.values(createArg)).not.toContain('password1');
    });

    it('normalizes the email (trim + lowercase) before checking and storing it', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      usersService.create.mockResolvedValue({
        id: 'user-2',
        email: 'bob@example.com',
        passwordHash: 'hashed:password1',
      });

      await authService.register({ email: '  Bob@Example.COM ', password: 'password1' });

      expect(usersService.findByEmail).toHaveBeenCalledWith('bob@example.com');
      expect(usersService.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'bob@example.com' }),
      );
    });

    it('throws ConflictException when a user with this email already exists', async () => {
      usersService.findByEmail.mockResolvedValue(existingUser);

      await expect(
        authService.register({ email: 'alice@example.com', password: 'whatever1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(usersService.create).not.toHaveBeenCalled();
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('returns an access token for an existing user with a correct password', async () => {
      usersService.findByEmail.mockResolvedValue(existingUser);
      passwordHasher.verify.mockResolvedValue(true);

      const result = await authService.login({
        email: 'alice@example.com',
        password: 'secret123',
      });

      expect(usersService.findByEmail).toHaveBeenCalledWith('alice@example.com');
      expect(passwordHasher.verify).toHaveBeenCalledWith('secret123', 'hashed:secret123');
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: 'user-1',
        email: 'alice@example.com',
      });
      expect(result).toEqual({ accessToken: 'signed.jwt.token' });
    });

    it('does not create a user', async () => {
      usersService.findByEmail.mockResolvedValue(existingUser);
      passwordHasher.verify.mockResolvedValue(true);

      await authService.login({ email: 'alice@example.com', password: 'secret123' });

      expect(usersService.create).not.toHaveBeenCalled();
    });

    it('normalizes the email (trim + lowercase) before looking the user up', async () => {
      usersService.findByEmail.mockResolvedValue(existingUser);
      passwordHasher.verify.mockResolvedValue(true);

      await authService.login({ email: ' ALICE@example.com ', password: 'secret123' });

      expect(usersService.findByEmail).toHaveBeenCalledWith('alice@example.com');
    });

    it('throws UnauthorizedException when the user does not exist', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(
        authService.login({ email: 'nobody@example.com', password: 'secret123' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when the password is wrong', async () => {
      usersService.findByEmail.mockResolvedValue(existingUser);
      passwordHasher.verify.mockResolvedValue(false);

      await expect(
        authService.login({ email: 'alice@example.com', password: 'wrong-password' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('uses the same error message for an unknown email and a wrong password', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      const unknownEmailError = await authService
        .login({ email: 'nobody@example.com', password: 'secret123' })
        .catch((error: unknown) => error);

      usersService.findByEmail.mockResolvedValue(existingUser);
      passwordHasher.verify.mockResolvedValue(false);
      const wrongPasswordError = await authService
        .login({ email: 'alice@example.com', password: 'wrong-password' })
        .catch((error: unknown) => error);

      expect(unknownEmailError).toBeInstanceOf(UnauthorizedException);
      expect(wrongPasswordError).toBeInstanceOf(UnauthorizedException);
      expect((unknownEmailError as Error).message).toBe((wrongPasswordError as Error).message);
    });
  });
});
