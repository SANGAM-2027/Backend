import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ROLE_CATALOG, UNGRANTED_PERMISSIONS } from './role-catalog.js';

const RBAC_MIGRATIONS = ['0003_rbac_seed.sql', '0004_admin_eligibility_sequential_ids.sql'];

describe('role catalog', () => {
  it('matches the grants in the RBAC seed migrations', async () => {
    const files = await Promise.all(
      RBAC_MIGRATIONS.map((name) => readFile(new URL(`../../migrations/${name}`, import.meta.url), 'utf8')),
    );
    const sql = files.join('\n');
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

  it('grants eligibility decisions to system administrators only', () => {
    for (const [roleKey, role] of Object.entries(ROLE_CATALOG)) {
      expect((role.permissions as readonly string[]).includes('eligibility.decide')).toBe(roleKey === 'system_administrator');
    }
  });
});
