import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgEditionsUnitOfWork } from './editions.repository.js';
import { EVENT_CATALOG } from './event-catalog.js';

function fakeQuery(rows: Record<string, unknown>[] = [], rowCount = rows.length) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount } as unknown as QueryResult;
  };
  return { calls, unit: new PgEditionsUnitOfWork(query) };
}

const EDITION_ID = '00000000-0000-4000-8000-0000000000e1';

describe('PgEditionsUnitOfWork', () => {
  it('returns null when the edition key already exists', async () => {
    const { calls, unit } = fakeQuery([]);
    await expect(
      unit.insertEdition({ editionKey: '2026', displayName: 'Sangam 2026', timeZone: 'UTC', startsAt: null, endsAt: null }),
    ).resolves.toBeNull();
    expect(calls[0]?.text).toContain('ON CONFLICT (edition_key) DO NOTHING');
    expect(calls[0]?.params).toEqual(['2026', 'Sangam 2026', 'UTC', null, null]);
  });

  it('attaches catalog events through bound arrays joined to seeded sports', async () => {
    const { calls, unit } = fakeQuery([], EVENT_CATALOG.length);
    await expect(unit.attachEvents(EDITION_ID, EVENT_CATALOG, 'admin-id')).resolves.toBe(EVENT_CATALOG.length);
    expect(calls[0]?.text).toContain('JOIN sports s ON s.sport_key = t.sport_key AND s.active');
    expect(calls[0]?.params[0]).toBe(EDITION_ID);
    expect(calls[0]?.params[2]).toEqual(EVENT_CATALOG.map((event) => event.key));
    expect(calls[0]?.text).not.toContain('blind-chess');
  });

  it('updates only the expected version', async () => {
    const { calls, unit } = fakeQuery([]);
    await expect(
      unit.updateEdition(EDITION_ID, 3, {
        status: 'active',
        registrationOpensAt: null,
        registrationClosesAt: null,
        startsAt: null,
        endsAt: null,
      }),
    ).resolves.toBeNull();
    expect(calls[0]?.text).toContain('WHERE id = $1 AND version = $2');
    expect(calls[0]?.params.slice(0, 3)).toEqual([EDITION_ID, 3, 'active']);
  });

  it('lists published events only, by keyset page', async () => {
    const { calls, unit } = fakeQuery([]);
    await unit.listPublishedEvents(EDITION_ID, null, 51);
    expect(calls[0]?.text).toContain("e.status = 'published'");
    expect(calls[0]?.text).toContain('ORDER BY e.id');
    expect(calls[0]?.params).toEqual([EDITION_ID, null, 51]);
  });

  it('keeps SQL text free of interpolated values and SELECT *', async () => {
    const source = await readFile(new URL('./editions.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThan(5);
    for (const statement of sql) {
      expect(statement).not.toContain('${');
      expect(statement).not.toMatch(/SELECT\s+\*/);
    }
  });
});
