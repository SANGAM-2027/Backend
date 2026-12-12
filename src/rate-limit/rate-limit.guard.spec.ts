import 'reflect-metadata';
import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../auth/auth.service.js';
import { ApiProblem } from '../http/api-problem.js';
import { CompatError } from '../http/compat.js';
import { RateLimit, RateLimitGuard } from './rate-limit.guard.js';
import { FixedWindowRateLimiter } from './rate-limiter.js';
import type { RateLimitSettings } from './rate-limit.settings.js';

class Probe {
  @RateLimit('registration')
  register(): void {}

  @RateLimit('qr-verification')
  verify(): void {}

  @RateLimit('food-redemption')
  redeem(): void {}

  open(): void {}
}

const settings: RateLimitSettings = {
  registration: { ipMax: 3, emailMax: 1, windowMs: 600_000 },
  scanner: { max: 2, windowMs: 60_000 },
};

function fakeResponse() {
  const headers = new Map<string, string>();
  return { headers, setHeader: (name: string, value: string) => headers.set(name, value) };
}

function call(guard: RateLimitGuard, handler: () => void, request: object) {
  const response = fakeResponse();
  const context = {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response, getNext: () => undefined }),
    getHandler: () => handler,
    getClass: () => Probe,
  } as unknown as ExecutionContext;
  try {
    return { allowed: guard.canActivate(context), error: undefined, headers: response.headers };
  } catch (error) {
    return { allowed: false, error, headers: response.headers };
  }
}

function actor(userId: string): AuthContext {
  return { sessionId: `session-${userId}`, userId, status: 'active', roles: [], permissions: new Set() };
}

const registrant = (email: string, ip = '203.0.113.7') => ({ ip, body: { personal: { email } } });

function newGuard() {
  return new RateLimitGuard(new Reflector(), settings, new FixedWindowRateLimiter());
}

describe('RateLimitGuard', () => {
  it('ignores handlers without a policy', () => {
    const guard = newGuard();
    for (let i = 0; i < 10; i += 1) expect(call(guard, Probe.prototype.open, { ip: '1.1.1.1' }).allowed).toBe(true);
  });

  it('limits registration per normalized email with a website-shaped 429', () => {
    const guard = newGuard();
    const first = call(guard, Probe.prototype.register, registrant('Athlete@Example.org'));
    expect(first.allowed).toBe(true);
    expect(Object.fromEntries(first.headers)).toEqual({
      'RateLimit-Limit': '1',
      'RateLimit-Remaining': '0',
      'RateLimit-Reset': '600',
    });

    const repeat = call(guard, Probe.prototype.register, registrant('  athlete@example.ORG ', '198.51.100.9'));
    expect(repeat.error).toBeInstanceOf(CompatError);
    expect((repeat.error as CompatError).getStatus()).toBe(429);
    expect((repeat.error as CompatError).getResponse()).toEqual({
      message: 'Too many registration attempts. Wait a few minutes and try again.',
    });
    expect(repeat.headers.get('Retry-After')).toBe('600');

    expect(call(guard, Probe.prototype.register, registrant('other@example.org')).allowed).toBe(true);
  });

  it('limits registration per IP across different emails and malformed bodies', () => {
    const guard = newGuard();
    expect(call(guard, Probe.prototype.register, registrant('a@example.org')).allowed).toBe(true);
    expect(call(guard, Probe.prototype.register, registrant('b@example.org')).allowed).toBe(true);
    expect(call(guard, Probe.prototype.register, { ip: '203.0.113.7', body: { junk: true } }).allowed).toBe(true);
    const blocked = call(guard, Probe.prototype.register, registrant('c@example.org'));
    expect((blocked.error as CompatError).getStatus()).toBe(429);

    expect(call(guard, Probe.prototype.register, registrant('c@example.org', '203.0.113.8')).allowed).toBe(true);
  });

  it('keys scanner limits on the volunteer account, not the IP, with a problem-document 429', () => {
    const guard = newGuard();
    const venue = '192.0.2.1';
    expect(call(guard, Probe.prototype.verify, { ip: venue, authContext: actor('v1') }).allowed).toBe(true);
    expect(call(guard, Probe.prototype.verify, { ip: '192.0.2.99', authContext: actor('v1') }).allowed).toBe(true);
    const blocked = call(guard, Probe.prototype.verify, { ip: venue, authContext: actor('v1') });
    expect(blocked.error).toBeInstanceOf(ApiProblem);
    expect((blocked.error as ApiProblem).getStatus()).toBe(429);
    expect((blocked.error as ApiProblem).problem).toMatchObject({ code: 'RATE_LIMITED', retryable: true, errors: [] });
    expect(blocked.headers.get('Retry-After')).toBe('60');

    // Another counter on the same venue network, and the same volunteer's redemptions, are separate buckets.
    expect(call(guard, Probe.prototype.verify, { ip: venue, authContext: actor('v2') }).allowed).toBe(true);
    expect(call(guard, Probe.prototype.redeem, { ip: venue, authContext: actor('v1') }).allowed).toBe(true);
  });

  it('refuses a scanner route that reached it without a signed-in actor', () => {
    const result = call(newGuard(), Probe.prototype.redeem, { ip: '192.0.2.1' });
    expect((result.error as ApiProblem).getStatus()).toBe(401);
  });
});
