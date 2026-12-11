import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, type JwtModuleOptions } from '@nestjs/jwt';
import type { Env } from '../config/env.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { PasswordHasher } from './password-hasher.service.js';

// jsonwebtoken types durations as a template literal (`1h`, `15m`); the env is validated as such.
type ExpiresIn = NonNullable<NonNullable<JwtModuleOptions['signOptions']>['expiresIn']>;

@Module({
  imports: [
    UsersModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): JwtModuleOptions => {
        const expiresIn = config.get('JWT_EXPIRES_IN', { infer: true });
        return {
          secret: config.get('JWT_SECRET', { infer: true }),
          signOptions: {
            // A bare number means seconds; otherwise a duration string such as "1h".
            expiresIn: (/^\d+$/.test(expiresIn) ? Number(expiresIn) : expiresIn) as ExpiresIn,
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, PasswordHasher, JwtAuthGuard],
  // JwtModule is re-exported because JwtAuthGuard depends on JwtService wherever it is used.
  exports: [JwtModule, JwtAuthGuard],
})
export class AuthModule {}
