import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgRegistrationsUnitOfWork } from './registrations.repository.js';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgRegistrationsUnitOfWork(query) };
}

const IDS = {
  edition: '00000000-0000-4000-8000-0000000000e1',
  participant: '00000000-0000-4000-8000-0000000000a1',
  registration: '00000000-0000-4000-8000-0000000000b1',
};

describe('PgRegistrationsUnitOfWork', () => {
  it('binds applicant contact details instead of embedding them', async () => {
    const { calls, unit } = fakeQuery([{ id: IDS.registration }]);
    await unit.insertRegistration({
      reference: 'SANGAM-ABCDEFGH',
      editionId: IDS.edition,
      participantId: IDS.participant,
      registrationType: 'individual',
      fullName: 'Asha Rao',
      email: 'asha@example.org',
      phone: '9876543210',
      city: 'Pune',
      age: 19,
      gender: null,
      institution: 'City School',
      payloadVersion: 'website-v1',
    });
    const [call] = calls;
    expect(call?.params).toContain('asha@example.org');
    expect(call?.text).not.toContain('asha@example.org');
    expect(call?.text).toContain('ON CONFLICT (registration_reference) DO NOTHING');
  });

  it('returns null when a reference collides', async () => {
    const { unit } = fakeQuery([]);
    await expect(
      unit.insertRegistration({
        reference: 'SANGAM-ABCDEFGH',
        editionId: IDS.edition,
        participantId: IDS.participant,
        registrationType: 'individual',
        fullName: 'A',
        email: 'a@example.org',
        phone: '9876543210',
        city: 'Pune',
        age: 19,
        gender: null,
        institution: 'School',
        payloadVersion: 'website-v1',
      }),
    ).resolves.toBeNull();
  });

  it('starts eligibility pending and records website consents through bound arrays', async () => {
    const eligibility = fakeQuery();
    await eligibility.unit.insertPendingEligibility(IDS.registration, IDS.participant);
    expect(eligibility.calls[0]?.text).toContain("'pending'");
    expect(eligibility.calls[0]?.params).toEqual([IDS.registration, IDS.participant]);

    const consents = fakeQuery();
    await consents.unit.insertConsents(IDS.registration, IDS.participant, [
      { consentTypeId: 'c1', choice: 'acknowledged' },
      { consentTypeId: 'c2', choice: 'declined' },
    ]);
    expect(consents.calls[0]?.params).toEqual([IDS.registration, IDS.participant, ['c1', 'c2'], ['acknowledged', 'declined']]);
  });

  it('never touches meal entitlements, QR credentials, or Sangam IDs', async () => {
    const source = await readFile(new URL('./registrations.repository.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/food_entitlements|qr_credentials|sangam_id/);
  });

  it('keeps SQL text free of interpolated values and SELECT *', async () => {
    const source = await readFile(new URL('./registrations.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)]
      .map((match) => match[1] ?? '')
      .filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThan(10);
    for (const statement of sql) {
      expect(statement).not.toContain('${');
      expect(statement).not.toMatch(/SELECT\s+\*/);
    }
  });
});
