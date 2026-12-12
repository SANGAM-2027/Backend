import { describe, expect, it } from 'vitest';
import { FixedWindowRateLimiter, type RateLimitBucket } from './rate-limiter.js';

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

const bucket = (key: string, limit: number, windowMs = 60_000): RateLimitBucket => ({ key, limit, windowMs });

describe('FixedWindowRateLimiter', () => {
  it('admits up to the limit, then denies with Retry-After until the window resets', () => {
    const time = clock();
    const limiter = new FixedWindowRateLimiter(time.now);

    expect(limiter.consume([bucket('a', 2)])).toEqual({
      allowed: true,
      limit: 2,
      remaining: 1,
      resetSeconds: 60,
      retryAfterSeconds: 0,
    });
    expect(limiter.consume([bucket('a', 2)]).remaining).toBe(0);
    time.advance(15_500);
    expect(limiter.consume([bucket('a', 2)])).toEqual({
      allowed: false,
      limit: 2,
      remaining: 0,
      resetSeconds: 45,
      retryAfterSeconds: 45,
    });

    time.advance(44_500);
    expect(limiter.consume([bucket('a', 2)])).toMatchObject({ allowed: true, remaining: 1, resetSeconds: 60 });
  });

  it('keeps separate keys independent', () => {
    const limiter = new FixedWindowRateLimiter(clock().now);
    expect(limiter.consume([bucket('a', 1)]).allowed).toBe(true);
    expect(limiter.consume([bucket('a', 1)]).allowed).toBe(false);
    expect(limiter.consume([bucket('b', 1)]).allowed).toBe(true);
  });

  it('denies when any bucket is full and then consumes from none of them', () => {
    const limiter = new FixedWindowRateLimiter(clock().now);
    expect(limiter.consume([bucket('email', 1)]).allowed).toBe(true);

    const denied = limiter.consume([bucket('ip', 3), bucket('email', 1)]);
    expect(denied).toMatchObject({ allowed: false, limit: 1, remaining: 0 });
    // The denied request did not use up the IP bucket.
    expect(limiter.consume([bucket('ip', 3)])).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('reports the bucket closest to exhaustion', () => {
    const limiter = new FixedWindowRateLimiter(clock().now);
    expect(limiter.consume([bucket('ip', 10), bucket('email', 2)])).toMatchObject({ limit: 2, remaining: 1 });
  });

  it('bounds memory by evicting expired, then oldest, keys', () => {
    const time = clock();
    const limiter = new FixedWindowRateLimiter(time.now, 2);
    limiter.consume([bucket('old', 1, 1_000)]);
    limiter.consume([bucket('kept', 1)]);
    time.advance(2_000);
    limiter.consume([bucket('new', 1)]);
    limiter.consume([bucket('newest', 1)]);

    // 'old' expired and 'kept' was the oldest live key, so both counters were dropped.
    expect(limiter.consume([bucket('kept', 1)]).allowed).toBe(true);
    expect(limiter.consume([bucket('newest', 1)]).allowed).toBe(false);
  });
});
