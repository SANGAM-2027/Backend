export interface RateLimitBucket {
  key: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Limit, remaining count, and reset of the bucket closest to exhaustion. */
  limit: number;
  remaining: number;
  resetSeconds: number;
  /** Zero when allowed. */
  retryAfterSeconds: number;
}

interface Window {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window counters held in this process's memory. Each API instance counts on its own,
 * so the effective limit behind N instances is up to N times the configured value.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 50_000,
  ) {}

  /** Admits the request only when every bucket has room. A denied request consumes nothing. */
  consume(buckets: readonly [RateLimitBucket, ...RateLimitBucket[]]): RateLimitDecision {
    const at = this.now();
    const current = buckets.map((bucket) => ({ bucket, window: this.windowFor(bucket, at) }));
    const exhausted = current.filter(({ bucket, window }) => window.count >= bucket.limit);
    if (exhausted.length > 0) {
      const retryAfterMs = Math.max(...exhausted.map(({ window }) => window.resetAt - at));
      return { ...tightest(current, at), allowed: false, retryAfterSeconds: toSeconds(retryAfterMs) };
    }
    for (const { bucket, window } of current) {
      window.count += 1;
      this.windows.set(bucket.key, window);
    }
    this.evict(at);
    return { ...tightest(current, at), allowed: true, retryAfterSeconds: 0 };
  }

  private windowFor(bucket: RateLimitBucket, at: number): Window {
    const existing = this.windows.get(bucket.key);
    if (existing && existing.resetAt > at) return existing;
    return { count: 0, resetAt: at + bucket.windowMs };
  }

  private evict(at: number): void {
    if (this.windows.size <= this.maxKeys) return;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= at) this.windows.delete(key);
    }
    for (const key of this.windows.keys()) {
      if (this.windows.size <= this.maxKeys) break;
      this.windows.delete(key);
    }
  }
}

function tightest(
  current: { bucket: RateLimitBucket; window: Window }[],
  at: number,
): Pick<RateLimitDecision, 'limit' | 'remaining' | 'resetSeconds'> {
  const rows = current.map(({ bucket, window }) => ({
    limit: bucket.limit,
    remaining: Math.max(0, bucket.limit - window.count),
    resetSeconds: toSeconds(window.resetAt - at),
  }));
  rows.sort((a, b) => a.remaining - b.remaining || b.resetSeconds - a.resetSeconds);
  return rows[0]!;
}

function toSeconds(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000));
}
