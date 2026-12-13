import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgMealsUnitOfWork } from './meals.repository.js';

const SERVICE = '00000000-0000-4000-8000-0000000000c1';
const EDITION = '00000000-0000-4000-8000-0000000000e1';
const PARTICIPANT = '00000000-0000-4000-8000-0000000000a1';
const ISSUER = '00000000-0000-4000-8000-0000000000b1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgMealsUnitOfWork(query) };
}

describe('PgMealsUnitOfWork', () => {
  it('issues entitlements only from eligible decisions in the service edition, skipping active holders', async () => {
    const { calls, unit } = fakeQuery([{ participant_id: PARTICIPANT, entitlement_id: null }]);
    const rows = await unit.issueEntitlements({
      mealServiceId: SERVICE,
      editionId: EDITION,
      issuedByUserId: ISSUER,
      requested: [{ participantId: PARTICIPANT, registrationId: null }],
      registrationTypes: null,
    });
    expect(rows).toEqual([{ participantId: PARTICIPANT, entitlementId: null }]);
    const text = calls[0]!.text;
    expect(text).toContain("e.status = 'eligible'");
    expect(text).toContain('r.edition_id = $2');
    expect(text).toContain("ON CONFLICT (meal_service_id, participant_id) WHERE status = 'active' DO NOTHING");
    expect(calls[0]?.params).toEqual([SERVICE, EDITION, ISSUER, null, [PARTICIPANT], [null], true]);
  });

  it('binds the registration-type filter for rule issuance', async () => {
    const { calls, unit } = fakeQuery([]);
    await unit.issueEntitlements({
      mealServiceId: SERVICE,
      editionId: EDITION,
      issuedByUserId: ISSUER,
      requested: null,
      registrationTypes: ['official'],
    });
    expect(calls[0]?.params).toEqual([SERVICE, EDITION, ISSUER, ['official'], [], [], false]);
  });

  it('reports which uniqueness rule a duplicate meal service broke', async () => {
    const { calls, unit } = fakeQuery([]);
    const result = await unit.insertMealService({
      editionId: EDITION,
      serviceKey: 'lunch-1',
      mealPeriod: 'lunch',
      serviceDate: '2026-12-20',
      startsAt: null,
      endsAt: null,
      locationName: null,
    });
    expect(result).toEqual({ conflict: 'period' });
    expect(calls[0]?.text).toContain('ON CONFLICT DO NOTHING');
    expect(calls[0]?.text).toContain('service_date::text');
    expect(calls[1]?.params).toEqual([EDITION, 'lunch-1']);
  });

  it('lists services and stations by keyset page without locking rows', async () => {
    const { calls, unit } = fakeQuery([
      { id: SERVICE, meal_service_id: SERVICE, station_code: 'A-1', display_name: 'Counter A', status: 'active', created_at: new Date(0) },
    ]);
    await unit.listMealServices(EDITION, null, 26);
    expect(calls[0]?.text).toContain('WHERE edition_id = $1');
    expect(calls[0]?.text).toContain('service_date::text');
    expect(calls[0]?.text).not.toContain('FOR UPDATE');
    expect(calls[0]?.params).toEqual([EDITION, null, 26]);

    const stations = await unit.listStations(SERVICE, PARTICIPANT, 3);
    expect(calls[1]?.text).toContain('FROM service_stations');
    expect(calls[1]?.text).toContain('ORDER BY id');
    expect(calls[1]?.params).toEqual([SERVICE, PARTICIPANT, 3]);
    expect(stations[0]).toMatchObject({ mealServiceId: SERVICE, stationCode: 'A-1', displayName: 'Counter A' });

    await unit.findMealService(SERVICE);
    expect(calls[2]?.text).not.toContain('FOR UPDATE');
    expect(calls[2]?.params).toEqual([SERVICE]);
  });

  it('keeps every statement parameterized', async () => {
    const source = await readFile(new URL('./meals.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThanOrEqual(5);
    for (const statement of sql) expect(statement).not.toContain('${');
  });
});
