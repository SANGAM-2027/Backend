import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgInvitationsUnitOfWork } from './invitations.repository.js';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgInvitationsUnitOfWork(query) };
}

const EDITION = '00000000-0000-4000-8000-0000000000e1';

describe('PgInvitationsUnitOfWork', () => {
  it('stores the digest and resolves the role by key', async () => {
    const expiresAt = new Date();
    const { calls, unit } = fakeQuery([{ id: 'inv-1', expires_at: expiresAt }]);
    const digest = Buffer.alloc(32, 7);
    await expect(
      unit.insertInvitation({
        emailNormalized: 'scan@example.org',
        roleKey: 'volunteer',
        editionId: EDITION,
        stationId: null,
        tokenDigest: digest,
        createdByUserId: 'organizer-id',
        expiresAt,
      }),
    ).resolves.toEqual({ id: 'inv-1', expiresAt });
    expect(calls[0]?.text).toContain('WHERE r.role_key = $2');
    expect(calls[0]?.params).toEqual(['scan@example.org', 'volunteer', EDITION, null, digest, 'organizer-id', expiresAt]);
    expect(calls[0]?.text).not.toContain('scan@example.org');
  });

  it('returns null for an unknown role', async () => {
    const { unit } = fakeQuery([]);
    await expect(
      unit.insertInvitation({
        emailNormalized: 'a@example.org',
        roleKey: 'nobody',
        editionId: EDITION,
        stationId: null,
        tokenDigest: Buffer.alloc(32),
        createdByUserId: 'u',
        expiresAt: new Date(),
      }),
    ).resolves.toBeNull();
  });

  it('serializes invitations per target and only counts live pending rows', async () => {
    const lock = fakeQuery();
    await lock.unit.lockInvitationTarget('a@example.org', 'volunteer', EDITION);
    expect(lock.calls[0]?.text).toContain('pg_advisory_xact_lock');
    expect(lock.calls[0]?.params).toEqual([`invitation:a@example.org:volunteer:${EDITION}`]);

    const pending = fakeQuery([{ '?column?': 1 }]);
    await expect(pending.unit.hasPendingInvitation('a@example.org', 'volunteer', EDITION)).resolves.toBe(true);
    expect(pending.calls[0]?.text).toMatch(/accepted_at IS NULL[\s\S]*revoked_at IS NULL[\s\S]*expires_at > now\(\)/);
  });

  it('keeps SQL text free of interpolated values', async () => {
    const source = await readFile(new URL('./invitations.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT)\b/.test(text));
    expect(sql.length).toBeGreaterThan(2);
    for (const statement of sql) expect(statement).not.toContain('${');
  });
});
