import { safeEqualBuffers } from '../auth/session-token.js';
import type { IdempotencyScope, IdempotencyStore } from './idempotency.store.js';

export const IDEMPOTENCY_RETENTION_MS = 7 * 86_400_000;

export interface IdempotentResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}

export class IdempotencyKeyReusedError extends Error {
  constructor() {
    super('Idempotency key was reused with a different request.');
    this.name = 'IdempotencyKeyReusedError';
  }
}

/**
 * Runs `work` once per key inside the caller's transaction. A repeat with the same
 * fingerprint returns the stored response; a different fingerprint throws
 * IdempotencyKeyReusedError. A null key runs `work` without replay protection.
 */
export async function runIdempotent<T>(
  store: IdempotencyStore,
  scope: Omit<IdempotencyScope, 'key'> & { key: string | null },
  fingerprint: Buffer,
  work: () => Promise<{ status: number; body: T; resourceType: string; resourceId: string | null }>,
): Promise<IdempotentResult<T>> {
  if (scope.key === null) {
    const result = await work();
    return { status: result.status, body: result.body, replayed: false };
  }
  const keyed: IdempotencyScope = { ...scope, key: scope.key };
  await store.lock(keyed);
  const stored = await store.find(keyed);
  if (stored) {
    if (!safeEqualBuffers(stored.fingerprint, fingerprint)) throw new IdempotencyKeyReusedError();
    return { status: stored.status, body: stored.body as T, replayed: true };
  }
  const result = await work();
  await store.save({
    ...keyed,
    fingerprint,
    status: result.status,
    body: result.body,
    resourceType: result.resourceType,
    resourceId: result.resourceId,
    expiresAt: new Date(Date.now() + IDEMPOTENCY_RETENTION_MS),
  });
  return { status: result.status, body: result.body, replayed: false };
}
