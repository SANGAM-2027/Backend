import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgVolunteersUnitOfWork } from './volunteers.repository.js';

const VOLUNTEER = '00000000-0000-4000-8000-0000000000d1';
const EDITION = '00000000-0000-4000-8000-0000000000e1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgVolunteersUnitOfWork(query) };
}

describe('PgVolunteersUnitOfWork', () => {
  it('only finds volunteers holding an active volunteer role in the edition', async () => {
    const { calls, unit } = fakeQuery([]);
    await expect(unit.findVolunteerInEdition(VOLUNTEER, EDITION)).resolves.toBeNull();
    expect(calls[0]?.text).toContain("r.role_key = 'volunteer'");
    expect(calls[0]?.text).toContain('ura.revoked_at IS NULL');
    expect(calls[0]?.params).toEqual([VOLUNTEER, EDITION]);
  });

  it('serializes duplicate checks on the volunteer row', async () => {
    const { calls, unit } = fakeQuery([]);
    await unit.hasActiveDuplicate({
      volunteerId: VOLUNTEER,
      editionId: EDITION,
      assignmentType: 'identity_verify',
      mealServiceId: null,
      stationId: null,
      startsAt: null,
      endsAt: null,
      assignedByUserId: VOLUNTEER,
    });
    expect(calls[0]?.text).toContain('FOR UPDATE');
    expect(calls[1]?.params).toEqual([VOLUNTEER, EDITION, 'identity_verify', null, null]);
  });

  it('keeps every statement parameterized', async () => {
    const source = await readFile(new URL('./volunteers.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThanOrEqual(5);
    for (const statement of sql) expect(statement).not.toContain('${');
  });
});
