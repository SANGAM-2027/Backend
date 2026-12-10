import type { RoleKey } from './role-catalog.js';

export const SESSION_COOKIE_NAME = 'sangam_session';
export const CSRF_COOKIE_NAME = 'sangam_csrf';

/** Guard names used by routes, mapped to the canonical role_key values. */
export const ROLE_ALIASES = {
  admin: 'system_administrator',
  staff: 'organizer',
  scanner: 'volunteer',
  participant: 'participant',
  system_administrator: 'system_administrator',
  organizer: 'organizer',
  volunteer: 'volunteer',
} as const satisfies Record<string, RoleKey>;

export type RoleAlias = keyof typeof ROLE_ALIASES;

export function canonicalRole(alias: RoleAlias): RoleKey {
  return ROLE_ALIASES[alias];
}
