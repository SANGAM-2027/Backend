import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

export const RATE_LIMIT_SETTINGS = Symbol('RATE_LIMIT_SETTINGS');

export interface RateLimitSettings {
  registration: { ipMax: number; emailMax: number; windowMs: number };
  scanner: { max: number; windowMs: number };
}

export function rateLimitSettings(config: ConfigService<Env, true>): RateLimitSettings {
  return {
    registration: {
      ipMax: config.get('RATE_LIMIT_REGISTRATION_IP_MAX', { infer: true }),
      emailMax: config.get('RATE_LIMIT_REGISTRATION_EMAIL_MAX', { infer: true }),
      windowMs: config.get('RATE_LIMIT_REGISTRATION_WINDOW_SECONDS', { infer: true }) * 1000,
    },
    scanner: {
      max: config.get('RATE_LIMIT_SCANNER_MAX', { infer: true }),
      windowMs: config.get('RATE_LIMIT_SCANNER_WINDOW_SECONDS', { infer: true }) * 1000,
    },
  };
}
