import { ROLE_CATALOG, type RoleKey } from './role-catalog.js';

export interface Actor {
  userId: string;
  roles: readonly { key: string; editionId: string | null }[];
  permissions: ReadonlySet<string>;
}

/**
 * True when one of the actor's active roles grants `permission` for `editionId`.
 * A role assigned without an edition applies to every edition.
 */
export function hasEditionPermission(actor: Actor, permission: string, editionId: string): boolean {
  if (!actor.permissions.has(permission)) return false;
  return actor.roles.some(
    (role) =>
      (role.editionId === null || role.editionId === editionId) &&
      role.key in ROLE_CATALOG &&
      (ROLE_CATALOG[role.key as RoleKey].permissions as readonly string[]).includes(permission),
  );
}

/** The role key recorded in audit rows for an action taken under `permission`. */
export function actingRoleKey(actor: Actor, permission: string): string {
  const role = actor.roles.find(
    (item) =>
      item.key in ROLE_CATALOG &&
      (ROLE_CATALOG[item.key as RoleKey].permissions as readonly string[]).includes(permission),
  );
  return role?.key ?? 'unknown';
}
