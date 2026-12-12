import { type CanActivate, type ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac, randomBytes } from 'node:crypto';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiProblem, unauthenticated } from '../http/api-problem.js';
import { CompatError } from '../http/compat.js';
import type { ContextRequest } from '../http/request-context.js';
import { FixedWindowRateLimiter, type RateLimitBucket } from './rate-limiter.js';
import { RATE_LIMIT_SETTINGS, type RateLimitSettings } from './rate-limit.settings.js';

export type RateLimitPolicy = 'registration' | 'qr-verification' | 'food-redemption';

const RATE_LIMIT_POLICY = 'sangam:rate-limit-policy';

/** Scanner policies key on the signed-in volunteer, so list this guard after `AuthGuard`. */
export const RateLimit = (policy: RateLimitPolicy) => SetMetadata(RATE_LIMIT_POLICY, policy);

// Only the email is read here; the route's own pipe validates the whole body afterwards.
const registrationEmailSchema = z.object({
  personal: z.object({ email: z.string().trim().toLowerCase().min(1).max(254) }),
});

// Process-local key: email buckets are never stored or logged in a reversible form.
const EMAIL_BUCKET_KEY = randomBytes(32);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(RATE_LIMIT_SETTINGS) private readonly settings: RateLimitSettings,
    private readonly limiter: FixedWindowRateLimiter,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const policy = this.reflector.get<RateLimitPolicy | undefined>(RATE_LIMIT_POLICY, context.getHandler());
    if (!policy) return true;
    const http = context.switchToHttp();
    const request = http.getRequest<ContextRequest>();
    const response = http.getResponse<Response>();

    const decision = this.limiter.consume(this.bucketsFor(policy, request));
    response.setHeader('RateLimit-Limit', String(decision.limit));
    response.setHeader('RateLimit-Remaining', String(decision.remaining));
    response.setHeader('RateLimit-Reset', String(decision.resetSeconds));
    if (decision.allowed) return true;

    response.setHeader('Retry-After', String(decision.retryAfterSeconds));
    if (policy === 'registration') {
      throw new CompatError(429, 'Too many registration attempts. Wait a few minutes and try again.');
    }
    throw new ApiProblem(429, 'RATE_LIMITED', 'Too many requests', 'Wait a moment, then scan again.', [], true);
  }

  private bucketsFor(policy: RateLimitPolicy, request: ContextRequest): [RateLimitBucket, ...RateLimitBucket[]] {
    if (policy === 'registration') {
      const { ipMax, emailMax, windowMs } = this.settings.registration;
      const buckets: [RateLimitBucket, ...RateLimitBucket[]] = [
        { key: `registration:ip:${request.ip ?? 'unknown'}`, limit: ipMax, windowMs },
      ];
      const parsed = registrationEmailSchema.safeParse(request.body);
      if (parsed.success) {
        const digest = createHmac('sha256', EMAIL_BUCKET_KEY).update(parsed.data.personal.email).digest('base64url');
        buckets.push({ key: `registration:email:${digest}`, limit: emailMax, windowMs });
      }
      return buckets;
    }
    // Venue counters share one network address, so scanner limits follow the volunteer account.
    if (!request.authContext) throw unauthenticated();
    const { max, windowMs } = this.settings.scanner;
    return [{ key: `${policy}:user:${request.authContext.userId}`, limit: max, windowMs }];
  }
}
