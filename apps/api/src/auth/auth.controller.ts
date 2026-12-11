import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  loginSchema,
  registerSchema,
  type AuthTokenResponse,
  type LoginDto,
  type RegisterDto,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  register(@Body({ schema: registerSchema }) dto: RegisterDto): Promise<AuthTokenResponse> {
    return this.authService.register(dto);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body({ schema: loginSchema }) dto: LoginDto): Promise<AuthTokenResponse> {
    return this.authService.login(dto);
  }
}
