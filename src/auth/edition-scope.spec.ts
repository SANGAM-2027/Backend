import { describe, expect, it } from 'vitest';
import { actingRoleKey, hasEditionPermission, type Actor } from './edition-scope.js';
import { permissionsFor } from './role-catalog.js';

const EDITION_A = '00000000-0000-4000-8000-00000000000a';
const EDITION_B = '00000000-0000-4000-8000-00000000000b';

function actor(roles: { key: 'organizer' | 'system_administrator' | 'volunteer'; editionId: string | null }[]): Actor {
  return {
    userId: 'user',
    roles,
    permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))),
  };
}

describe('hasEditionPermission', () => {
  it('limits an edition-scoped organizer to that edition', () => {
    const organizer = actor([{ key: 'organizer', editionId: EDITION_A }]);
    expect(hasEditionPermission(organizer, 'registration.decide', EDITION_A)).toBe(true);
    expect(hasEditionPermission(organizer, 'registration.decide', EDITION_B)).toBe(false);
  });

  it('does not let one role borrow another role scope', () => {
    const mixed = actor([
      { key: 'volunteer', editionId: EDITION_B },
      { key: 'organizer', editionId: EDITION_A },
    ]);
    expect(hasEditionPermission(mixed, 'edition.manage', EDITION_B)).toBe(false);
    expect(hasEditionPermission(mixed, 'scan.verify', EDITION_B)).toBe(true);
  });

  it('gives the administrator eligibility decisions in every edition but no edition operations', () => {
    const admin = actor([{ key: 'system_administrator', editionId: null }]);
    for (const permission of ['registration.decide', 'edition.manage', 'event.manage', 'volunteer.manage']) {
      expect(hasEditionPermission(admin, permission, EDITION_A)).toBe(false);
    }
    expect(hasEditionPermission(admin, 'eligibility.decide', EDITION_A)).toBe(true);
    expect(hasEditionPermission(admin, 'eligibility.decide', EDITION_B)).toBe(true);
    expect(actingRoleKey(admin, 'system.manage')).toBe('system_administrator');

    const organizer = actor([{ key: 'organizer', editionId: EDITION_A }]);
    expect(hasEditionPermission(organizer, 'eligibility.decide', EDITION_A)).toBe(false);
  });
});
