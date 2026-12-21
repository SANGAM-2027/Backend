import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { AnnouncementsModule } from './announcements/announcements.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CompetitionModule } from './competition/competition.module.js';
import { validateEnv } from './config/env.js';
import { DatabaseModule } from './database/database.module.js';
import { EditionsModule } from './editions/editions.module.js';
import { EligibilityModule } from './eligibility/eligibility.module.js';
import { HealthModule } from './health/health.module.js';
import { ProblemFilter } from './http/problem.filter.js';
import { RequestIdMiddleware } from './http/request-id.middleware.js';
import { InvitationsModule } from './invitations/invitations.module.js';
import { MealsModule } from './meals/meals.module.js';
import { QrModule } from './qr/qr.module.js';
import { RateLimitModule } from './rate-limit/rate-limit.module.js';
import { RegistrationsModule } from './registrations/registrations.module.js';
import { ScannerModule } from './scanner/scanner.module.js';
import { VolunteersModule } from './volunteers/volunteers.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Tests must not pick up a developer's local .env (and its database).
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateEnv,
    }),
    DatabaseModule,
    RateLimitModule,
    HealthModule,
    AuthModule,
    EditionsModule,
    RegistrationsModule,
    EligibilityModule,
    InvitationsModule,
    QrModule,
    MealsModule,
    VolunteersModule,
    ScannerModule,
    CompetitionModule,
    AnnouncementsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: ProblemFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*splat}');
  }
}
