import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgCompetitionUnitOfWork } from './competition.repository.js';

const EDITION = '00000000-0000-4000-8000-0000000000e1';
const EVENT = '00000000-0000-4000-8000-0000000000a1';
const FIXTURE = '00000000-0000-4000-8000-0000000000f1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgCompetitionUnitOfWork(query) };
}

describe('PgCompetitionUnitOfWork', () => {
  it('inserts a venue with bound parameters and a key conflict guard', async () => {
    const { calls, unit } = fakeQuery([]);
    await expect(
      unit.insertVenue({
        editionId: EDITION,
        parentVenueId: null,
        venueKey: 'main-ground',
        displayName: 'Main ground',
        kind: 'venue',
        notes: null,
        createdByUserId: 'user-1',
      }),
    ).resolves.toBeNull();
    expect(calls[0]?.text).toContain('ON CONFLICT (edition_id, venue_key) DO NOTHING');
    expect(calls[0]?.params).toEqual([EDITION, null, 'main-ground', 'Main ground', 'venue', null, 'user-1']);
    expect(calls[0]?.text).not.toContain(EDITION);
  });

  it('updates a fixture only when the version matches and the match is still open', async () => {
    const { calls, unit } = fakeQuery([]);
    await expect(
      unit.applyFixtureResult({
        fixtureId: FIXTURE,
        expectedVersion: 2,
        scoreA: 2,
        scoreB: 1,
        outcome: 'side_a',
        status: 'finalized',
        recordedByUserId: 'user-1',
      }),
    ).resolves.toBeNull();
    expect(calls[0]?.text).toContain('WHERE id = $1 AND version = $7 AND status IN');
    expect(calls[0]?.params).toEqual([FIXTURE, 2, 1, 'side_a', 'finalized', 'user-1', 2]);
  });

  it('replaces an event points table with bound arrays', async () => {
    const { calls, unit } = fakeQuery([]);
    await unit.replaceStandings(EDITION, EVENT, [
      {
        institutionKey: 'city school',
        institutionName: 'City School',
        played: 1,
        wins: 1,
        draws: 0,
        losses: 0,
        points: 3,
        scoreFor: 2,
        scoreAgainst: 0,
      },
    ]);
    expect(calls[0]?.text).toContain('DELETE FROM event_standings WHERE event_id = $1');
    expect(calls[0]?.params).toEqual([EVENT]);
    expect(calls[1]?.text).toContain('unnest(');
    expect(calls[1]?.params[0]).toBe(EDITION);
    expect(calls[1]?.params[1]).toBe(EVENT);
    expect(calls[1]?.params[2]).toEqual(['city school']);
    expect(calls[1]?.text).not.toContain('city school');
  });

  it('keeps SQL text free of interpolated values and SELECT *', async () => {
    const source = await readFile(new URL('./competition.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(text));
    expect(sql.length).toBeGreaterThan(8);
    for (const statement of sql) {
      expect(statement).not.toContain('${');
      expect(statement).not.toMatch(/SELECT\s+\*/);
    }
  });
});
