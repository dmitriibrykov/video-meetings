import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UsersService, type User } from '../users/users.service.js';
import type { AuthTokenResponse, LoginDto, RegisterDto } from './auth.schemas.js';
import { PasswordHasher } from './password-hasher.service.js';

export interface JwtPayload {
  sub: string;
  email: string;
}

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordHasher: PasswordHasher,
    private readonly jwtService: JwtService,
  ) {}

  async register({ email, password }: RegisterDto): Promise<AuthTokenResponse> {
    const normalizedEmail = normalizeEmail(email);

    if (await this.usersService.findByEmail(normalizedEmail)) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await this.passwordHasher.hash(password);
    const user = await this.usersService.create({ email: normalizedEmail, passwordHash });
    return this.issueToken(user);
  }

  async login({ email, password }: LoginDto): Promise<AuthTokenResponse> {
    const user = await this.usersService.findByEmail(normalizeEmail(email));

    // One message for both cases, so the response does not reveal which emails are registered.
    if (!user || !(await this.passwordHasher.verify(password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return this.issueToken(user);
  }

  private async issueToken(user: Pick<User, 'id' | 'email'>): Promise<AuthTokenResponse> {
    const payload: JwtPayload = { sub: user.id, email: user.email };
    return { accessToken: await this.jwtService.signAsync(payload) };
  }
}
