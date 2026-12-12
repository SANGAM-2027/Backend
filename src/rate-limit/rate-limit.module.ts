import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FixedWindowRateLimiter } from './rate-limiter.js';
import { RATE_LIMIT_SETTINGS, rateLimitSettings } from './rate-limit.settings.js';

@Global()
@Module({
  providers: [
    { provide: RATE_LIMIT_SETTINGS, inject: [ConfigService], useFactory: rateLimitSettings },
    { provide: FixedWindowRateLimiter, useFactory: () => new FixedWindowRateLimiter() },
  ],
  exports: [RATE_LIMIT_SETTINGS, FixedWindowRateLimiter],
})
export class RateLimitModule {}
