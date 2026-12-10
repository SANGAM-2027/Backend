import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { AuthController } from './auth.controller.js';
import { AuthRepository, PgAuthRepository } from './auth.repository.js';
import { AuthGuard, CsrfGuard, PermissionsGuard, RolesGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { DevHmacIdTokenVerifier, GoogleIdTokenVerifier, GoogleJwksIdTokenVerifier } from './google-id-token.js';

@Module({
  controllers: [AuthController],
  providers: [
    PgAuthRepository,
    { provide: AuthRepository, useExisting: PgAuthRepository },
    {
      provide: GoogleIdTokenVerifier,
      useFactory: (config: ConfigService<Env, true>) => {
        const clientId = config.get('GOOGLE_CLIENT_ID', { infer: true });
        if (clientId) return new GoogleJwksIdTokenVerifier(clientId);
        const secret = config.get('AUTH_DEV_ID_TOKEN_SECRET', { infer: true });
        if (!secret) throw new Error('Google sign-in is not configured.');
        return new DevHmacIdTokenVerifier(secret);
      },
      inject: [ConfigService],
    },
    AuthService,
    AuthGuard,
    RolesGuard,
    PermissionsGuard,
    CsrfGuard,
  ],
  exports: [AuthService, AuthGuard, RolesGuard, PermissionsGuard, CsrfGuard],
})
export class AuthModule {}
