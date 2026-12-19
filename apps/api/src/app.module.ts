import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { validateEnv } from './config/env.js';
import { MeetingFilesModule } from './meeting-files/meeting-files.module.js';
import { MeetingsModule } from './meetings/meetings.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Paths are relative to the working directory, which is apps/api for `npm run ... -w api`.
      // The monorepo's .env lives at the root; an apps/api/.env, if present, takes precedence.
      envFilePath: ['.env', '../../.env'],
      validate: validateEnv,
    }),
    // Runs @Interval jobs, e.g. the abandoned-upload sweeper.
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    MeetingsModule,
    MeetingFilesModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Validates every parameter declared with a Standard Schema, e.g. @Body({ schema }).
    { provide: APP_PIPE, useValue: new StandardSchemaValidationPipe() },
  ],
})
export class AppModule {}
