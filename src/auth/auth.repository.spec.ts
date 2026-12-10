import { readFile } from 'node:fs/promises';
import type { QueryResult } from 'pg';
import { describe, expect, it } from 'vitest';
import type { SqlQuery } from '../database/database.service.js';
import { PgAuthUnitOfWork } from './auth.repository.js';

function fakeQuery(rows: Record<string, unknown>[] = []) {
  const calls: { text: string; params: readonly unknown[] }[] = [];
  const query: SqlQuery = async (text, params) => {
    calls.push({ text, params });
    return { rows, rowCount: rows.length } as unknown as QueryResult;
  };
  return { calls, unit: new PgAuthUnitOfWork(query) };
}

describe('PgAuthUnitOfWork', () => {
  it('binds the bootstrap key and the athlete email as parameters', async () => {
    const bootstrap = fakeQuery([
      {
        bootstrap_key: 'sangam-initial',
        allowlisted_google_subject: 'google-sub',
        consumed_at: null,
      },
    ]);
    await expect(bootstrap.unit.lockBootstrap('sangam-initial')).resolves.toMatchObject({
      allowlistedGoogleSubject: 'google-sub',
    });
    expect(bootstrap.calls[0]?.params).toEqual(['sangam-initial']);
    expect(bootstrap.calls[0]?.text).toContain('$1');
    expect(bootstrap.calls[0]?.text).not.toContain('sangam-initial');

    const email = 'athlete@example.org';
    const insert = fakeQuery([{ id: '00000000-0000-4000-8000-0000000000aa' }]);
    await insert.unit.insertUser(email);
    expect(insert.calls[0]?.params).toEqual([email]);
    expect(insert.calls[0]?.text).not.toContain(email);

    const link = fakeQuery([]);
    await link.unit.linkParticipantsByEmail('00000000-0000-4000-8000-0000000000aa', email);
    expect(link.calls[0]?.params).toEqual([email]);
    expect(link.calls[0]?.text).toContain('FOR UPDATE OF p');
    expect(link.calls[0]?.text).not.toContain(email);
  });

  it('keeps SQL text free of interpolated values', async () => {
    const source = await readFile(new URL('./auth.repository.ts', import.meta.url), 'utf8');
    const statements = [...source.matchAll(/`([^`]*)`/g)].map((match) => match[1] ?? '');
    const sql = statements.filter((statement) => /\b(SELECT|INSERT|UPDATE)\b/.test(statement));
    expect(sql.length).toBeGreaterThan(5);
    for (const statement of sql) {
      expect(statement).not.toContain('${');
    }
  });
});
