import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgEligibilityUnitOfWork } from './eligibility.repository.js';

const PARTICIPANT = '00000000-0000-4000-8000-0000000000a1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgEligibilityUnitOfWork(query) };
}

describe('PgEligibilityUnitOfWork', () => {
  it('increments the per-year counter with an upsert that locks the row', async () => {
    const { calls, unit } = fakeQuery([{ last_number: 7 }]);
    await expect(unit.nextSangamIdNumber(2026)).resolves.toBe(7);
    expect(calls[0]?.params).toEqual([2026]);
    expect(calls[0]?.text).toContain('ON CONFLICT (id_year) DO UPDATE');
    expect(calls[0]?.text).toContain('last_number = sangam_id_counters.last_number + 1');
  });

  it('assigns the ID only to a participant without one', async () => {
    const assignedAt = new Date();
    const { calls, unit } = fakeQuery([{ sangam_id: 'SGM-2026-0007', sangam_id_assigned_at: assignedAt }]);
    await expect(unit.assignSangamId(PARTICIPANT, 'SGM-2026-0007')).resolves.toEqual({ sangamId: 'SGM-2026-0007', assignedAt });
    expect(calls[0]?.params).toEqual([PARTICIPANT, 'SGM-2026-0007']);
    expect(calls[0]?.text).toContain('sangam_id IS NULL');

    await expect(fakeQuery([]).unit.assignSangamId(PARTICIPANT, 'SGM-2026-0008')).rejects.toThrow('already has a Sangam ID');
  });

  it('lists registrations with bound filters, a keyset cursor, and no contact fields', async () => {
    const { calls, unit } = fakeQuery([]);
    await unit.listRegistrations({ editionId: PARTICIPANT, eligibility: 'pending', registrationType: null, afterId: null, limit: 26 });
    expect(calls[0]?.params).toEqual([PARTICIPANT, 'pending', null, null, 26]);
    expect(calls[0]?.text).toContain('ORDER BY e.id');
    expect(calls[0]?.text).not.toMatch(/applicant_email|phone|emergency|accessibility/);
  });

  it('locks the decision and participant rows and never provisions meals', async () => {
    const source = await readFile(new URL('./eligibility.repository.ts', import.meta.url), 'utf8');
    expect(source).toContain('FOR UPDATE OF e, p');
    expect(source).not.toMatch(/food_entitlements/);
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThanOrEqual(4);
    for (const statement of sql) expect(statement).not.toContain('${');
  });
});
