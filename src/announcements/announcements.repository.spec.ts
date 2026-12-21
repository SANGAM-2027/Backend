import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgAnnouncementsUnitOfWork } from './announcements.repository.js';

const ID = '0195f2a4-7d1e-7c3a-9b1f-2a6c1d9e8f00';

function fakeQuery(rows: Record<string, unknown>[] = [], rowCount = rows.length) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount } as unknown as QueryResult;
  };
  return { calls, unit: new PgAnnouncementsUnitOfWork(query) };
}

function sqlRow(overrides: Record<string, unknown> = {}) {
  const at = new Date('2027-01-10T04:30:00Z');
  return {
    id: ID,
    message: 'Gates open at 8 am',
    is_active: true,
    expires_at: null,
    created_by_user_id: 'admin',
    created_at: at,
    updated_at: at,
    ...overrides,
  };
}

describe('PgAnnouncementsUnitOfWork', () => {
  it('inserts with parameters only and maps the returned row', async () => {
    const { calls, unit } = fakeQuery([sqlRow()]);
    const row = await unit.insert({ message: "It's on", isActive: true, expiresAt: null, createdByUserId: 'admin' });
    expect(row).toMatchObject({ id: ID, isActive: true, expiresAt: null, createdByUserId: 'admin' });
    expect(calls[0]?.params).toEqual(["It's on", true, null, 'admin']);
    expect(calls[0]?.text).not.toContain("It's on");
  });

  it('keeps untouched columns, and clears the expiry only when asked', async () => {
    const { calls, unit } = fakeQuery([sqlRow()]);
    await unit.update(ID, { isActive: false });
    await unit.update(ID, { expiresAt: null });
    expect(calls[0]?.params).toEqual([ID, null, false, false, null]);
    expect(calls[1]?.params).toEqual([ID, null, null, true, null]);
    expect(calls[0]?.text).toContain('COALESCE($2::varchar, message)');
    expect(calls[0]?.text).toContain('CASE WHEN $4::boolean THEN $5::timestamptz ELSE expires_at END');
  });

  it('returns null or false when the announcement is missing', async () => {
    expect(await fakeQuery([]).unit.update(ID, { message: 'x' })).toBeNull();
    expect(await fakeQuery([], 0).unit.delete(ID)).toBe(false);
    expect(await fakeQuery([], 1).unit.delete(ID)).toBe(true);
  });

  it('lists newest first with a limit', async () => {
    const { calls, unit } = fakeQuery([sqlRow()]);
    await unit.listAll(100);
    expect(calls[0]?.text).toContain('ORDER BY created_at DESC, id DESC LIMIT $1');
    expect(calls[0]?.params).toEqual([100]);
  });
});
