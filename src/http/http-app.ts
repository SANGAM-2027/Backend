import type { CorsOptions } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Env } from '../config/env.js';

export const CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'Idempotency-Key',
  'X-CSRF-Token',
  'X-Request-Id',
  'X-Bootstrap-Token',
] as const;

export const CORS_EXPOSED_HEADERS = [
  'X-Request-Id',
  'Retry-After',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
] as const;

/** Returns null when no origin is listed, so no CORS headers are sent at all. */
export function corsOptions(origins: readonly string[]): CorsOptions | null {
  if (origins.length === 0) return null;
  return {
    // Exact string matches only; credentials cannot be combined with a wildcard.
    origin: [...origins],
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
    exposedHeaders: [...CORS_EXPOSED_HEADERS],
    maxAge: 600,
  };
}

/** Process-level HTTP settings shared by `main.ts` and the HTTP tests. Call before `init()`. */
export function configureHttpApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  app.disable('x-powered-by');
  // Per-IP registration limits need the client address behind the same-origin proxy.
  app.set('trust proxy', config.get('TRUST_PROXY_HOPS', { infer: true }));
  const cors = corsOptions(config.get('CORS_ORIGINS', { infer: true }));
  if (cors) app.enableCors(cors);
}
