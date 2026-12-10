import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ROLE_CATALOG, UNGRANTED_PERMISSIONS } from './role-catalog.js';

describe('role catalog', () => {
  it('matches the grants in the RBAC seed migration', async () => {
    const sql = await readFile(new URL('../../migrations/0003_rbac_seed.sql', import.meta.url), 'utf8');
    const grants = [...sql.matchAll(/\('([a-z0-9_.]+)', '([a-z0-9_.]+)'\)/g)].map((match) => [
      match[1],
      match[2],
    ]);
    const expected = Object.entries(ROLE_CATALOG).flatMap(([roleKey, role]) =>
      role.permissions.map((permission) => [roleKey, permission]),
    );
    expect(grants).toEqual(expected);
    for (const permission of UNGRANTED_PERMISSIONS) {
      expect(sql).toContain(`'${permission}'`);
      expect(grants.some((pair) => pair[1] === permission)).toBe(false);
    }
  });
});
