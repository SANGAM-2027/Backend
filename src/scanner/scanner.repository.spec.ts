import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgScannerUnitOfWork } from './scanner.repository.js';

const SERVICE = '00000000-0000-4000-8000-0000000000c1';
const PARTICIPANT = '00000000-0000-4000-8000-0000000000a1';
const EDITION = '00000000-0000-4000-8000-0000000000e1';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgScannerUnitOfWork(query) };
}

describe('PgScannerUnitOfWork', () => {
  it('locks the active entitlement before redeeming', async () => {
    const { calls, unit } = fakeQuery([{ id: 'ent' }]);
    await expect(unit.lockActiveEntitlement(SERVICE, PARTICIPANT)).resolves.toBe('ent');
    expect(calls[0]?.text).toContain("status = 'active'");
    expect(calls[0]?.text).toContain('FOR UPDATE');
    expect(calls[0]?.params).toEqual([SERVICE, PARTICIPANT]);
  });

  it('treats a manual reference that matches two people as not found', async () => {
    const { calls, unit } = fakeQuery([{ participant_id: 'a' }, { participant_id: 'b' }]);
    await expect(unit.resolveManualReference('SGM-2026-0001', EDITION)).resolves.toBeNull();
    expect(calls[0]?.params).toEqual(['SGM-2026-0001', EDITION]);
  });

  it('stores digests and server time on scan attempts, never the raw code', async () => {
    const { calls, unit } = fakeQuery([{ id: 'attempt', received_at: new Date() }]);
    const digest = Buffer.alloc(32, 1);
    await unit.insertScanAttempt({
      clientEventId: 'event',
      volunteerAssignmentId: null,
      scannerUserId: 'user',
      credentialId: null,
      participantId: null,
      entryChannel: 'qr',
      purpose: 'identity_verify',
      result: 'denied',
      presentedTokenDigest: digest,
      manualReferenceDigest: null,
      clientScannedAt: new Date(),
      requestFingerprint: digest,
      failureCode: 'ASSIGNMENT_REQUIRED',
    });
    expect(calls[0]?.text).toContain('now(), now()');
    expect(calls[0]?.params).toContain(digest);
    expect(calls[0]?.text).not.toContain('credential_token');
  });

  it('keeps every statement parameterized', async () => {
    const source = await readFile(new URL('./scanner.repository.ts', import.meta.url), 'utf8');
    const sql = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '').filter((text) => /\b(SELECT|INSERT|UPDATE)\b/.test(text));
    expect(sql.length).toBeGreaterThanOrEqual(5);
    for (const statement of sql) expect(statement).not.toContain('${');
  });
});
