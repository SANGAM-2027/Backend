import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgQrCredentialStore } from './qr-credential.store.js';
import { PgQrUnitOfWork } from './qr.repository.js';

const PARTICIPANT = '00000000-0000-4000-8000-0000000000a1';
const EDITION = '00000000-0000-4000-8000-0000000000e1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, query };
}

describe('PgQrCredentialStore', () => {
  it('inserts with the one-active-credential index as the conflict target and binds the wrapped key', async () => {
    const { calls, query } = fakeQuery([]);
    const wrapped = Buffer.from([1, 2, 3]);
    await expect(new PgQrCredentialStore(query).insert({ participantId: PARTICIPANT, editionId: EDITION, wrappedKey: wrapped })).resolves.toBeNull();
    expect(calls[0]?.text).toContain('ON CONFLICT (participant_id, edition_id) WHERE revoked_at IS NULL DO NOTHING');
    expect(calls[0]?.params).toEqual([PARTICIPANT, EDITION, wrapped]);
  });
});

describe('PgQrUnitOfWork', () => {
  it('reads only active links and active credentials, with eligibility computed in SQL', async () => {
    const { calls, query } = fakeQuery([]);
    const unit = new PgQrUnitOfWork(query);
    await unit.linkedParticipantIds('user-1');
    await unit.listActiveCredentials(PARTICIPANT);
    expect(calls[0]?.text).toContain('revoked_at IS NULL');
    expect(calls[1]?.text).toContain("e.status = 'eligible'");
    expect(calls[1]?.text).toContain('c.revoked_at IS NULL');
    expect(calls[1]?.params).toEqual([PARTICIPANT]);
  });

  it('reads the Sangam ID of one participant by id', async () => {
    const assignedAt = new Date('2026-12-13T10:00:00Z');
    const { calls, query } = fakeQuery([{ sangam_id: 'SGM-2026-0001', sangam_id_assigned_at: assignedAt }]);
    await expect(new PgQrUnitOfWork(query).findSangamId(PARTICIPANT)).resolves.toEqual({ sangamId: 'SGM-2026-0001', assignedAt });
    expect(calls[0]?.text).toContain('FROM participants WHERE id = $1');
    expect(calls[0]?.params).toEqual([PARTICIPANT]);
    await expect(new PgQrUnitOfWork(fakeQuery([]).query).findSangamId(PARTICIPANT)).resolves.toBeNull();
  });

  it('locks eligible participants without a credential for the backfill', async () => {
    const { calls, query } = fakeQuery([{ id: PARTICIPANT }]);
    await expect(new PgQrUnitOfWork(query).lockEligibleWithoutCredential(EDITION)).resolves.toEqual([PARTICIPANT]);
    expect(calls[0]?.text).toContain('FOR UPDATE OF p');
    expect(calls[0]?.params).toEqual([EDITION]);
  });

  it('keeps every statement parameterized', async () => {
    for (const file of ['./qr.repository.ts', './qr-credential.store.ts']) {
      const source = await readFile(new URL(file, import.meta.url), 'utf8');
      const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
      expect(sql.length).toBeGreaterThan(0);
      for (const statement of sql) expect(statement).not.toContain('${');
    }
  });
});
