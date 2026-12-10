import { describe, expect, it } from 'vitest';
import { MemoryDatabase, MemoryIdempotencyStore } from '../database/memory-database.js';
import { canonicalJson, requestFingerprint } from './fingerprint.js';
import { IdempotencyKeyReusedError, runIdempotent } from './idempotent.js';

describe('requestFingerprint', () => {
  it('ignores key order and absent optionals but not values', () => {
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [2, 'x'] } })).toBe('{"a":{"c":[2,"x"]},"b":1}');
    expect(requestFingerprint({ a: 1, b: 2 })).toEqual(requestFingerprint({ b: 2, a: 1 }));
    expect(requestFingerprint({ a: 1 })).not.toEqual(requestFingerprint({ a: 2 }));
    expect(canonicalJson({ at: new Date('2026-12-10T00:00:00Z') })).toBe('{"at":"2026-12-10T00:00:00.000Z"}');
  });
});

describe('runIdempotent', () => {
  const scope = { scope: 'test.scope', actorUserId: null };

  it('runs once per key and replays the stored response', async () => {
    const database = new MemoryDatabase();
    let runs = 0;
    const work = async () => {
      runs += 1;
      return { status: 201, body: { id: `run-${runs}` }, resourceType: 'thing', resourceId: null };
    };
    const first = await database.transaction((state) =>
      runIdempotent(new MemoryIdempotencyStore(state), { ...scope, key: 'k1' }, requestFingerprint({ a: 1 }), work),
    );
    const replay = await database.transaction((state) =>
      runIdempotent(new MemoryIdempotencyStore(state), { ...scope, key: 'k1' }, requestFingerprint({ a: 1 }), work),
    );
    expect(first).toEqual({ status: 201, body: { id: 'run-1' }, replayed: false });
    expect(replay).toEqual({ status: 201, body: { id: 'run-1' }, replayed: true });
    expect(runs).toBe(1);

    await expect(
      database.transaction((state) =>
        runIdempotent(new MemoryIdempotencyStore(state), { ...scope, key: 'k1' }, requestFingerprint({ a: 2 }), work),
      ),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
    expect(runs).toBe(1);
  });

  it('runs every time without a key and stores nothing', async () => {
    const database = new MemoryDatabase();
    const work = async () => ({ status: 201, body: { ok: true }, resourceType: 'thing', resourceId: null });
    for (let index = 0; index < 2; index += 1) {
      const result = await database.transaction((state) =>
        runIdempotent(new MemoryIdempotencyStore(state), { ...scope, key: null }, requestFingerprint({}), work),
      );
      expect(result.replayed).toBe(false);
    }
    expect(database.state.idempotency).toHaveLength(0);
  });

  it('separates scopes and actors that share a key', async () => {
    const database = new MemoryDatabase();
    let runs = 0;
    const work = async () => {
      runs += 1;
      return { status: 200, body: runs, resourceType: 'thing', resourceId: null };
    };
    const fingerprint = requestFingerprint({});
    for (const actorUserId of ['user-a', 'user-b']) {
      await database.transaction((state) =>
        runIdempotent(new MemoryIdempotencyStore(state), { scope: 'test.scope', actorUserId, key: 'shared' }, fingerprint, work),
      );
    }
    expect(runs).toBe(2);
  });
});
