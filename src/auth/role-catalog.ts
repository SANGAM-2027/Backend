const SELF_SERVICE = ['account.self.read', 'session.self.revoke'] as const;

/** MVP role keys and the only permissions each role receives. */
export const ROLE_CATALOG = {
  participant: {
    displayName: 'Participant',
    description: 'Athlete self-service for a linked registration.',
    permissions: [
      ...SELF_SERVICE,
      'participant.self.read',
      'participant.self.update',
      'registration.self.read',
      'qr.self.read',
      'qr.self.reissue',
      'food.entitlement.self.read',
    ],
  },
  volunteer: {
    displayName: 'Volunteer',
    description: 'Scanner at an assigned station.',
    permissions: [
      ...SELF_SERVICE,
      'volunteer.assignment.self.read',
      'scan.verify',
      'food.redemption.create',
    ],
  },
  organizer: {
    displayName: 'Organizer',
    description: 'Event staff for an assigned edition.',
    permissions: [
      ...SELF_SERVICE,
      'edition.manage',
      'registration.review',
      'registration.decide',
      'participant.read',
      'event.manage',
      'event.read_draft',
      'schedule.manage',
      'result.record',
      'sport.manage',
      'volunteer.manage',
      'volunteer.assignment.manage',
      'meal.manage',
      'food.entitlement.issue',
      'food.entitlement.read',
      'food.entitlement.revoke',
      'food.redemption.read',
      'qr.manage',
      'dashboard.read',
      'paper.reconciliation.manage',
    ],
  },
  system_administrator: {
    displayName: 'System administrator',
    description: 'Accounts, role grants, audit, and system configuration.',
    permissions: [...SELF_SERVICE, 'account.manage', 'role.manage', 'audit.read', 'system.manage', 'eligibility.decide'],
  },
} as const;

export type RoleKey = keyof typeof ROLE_CATALOG;

/** Seeded so a later grant can use them. No MVP role receives these by default. */
export const UNGRANTED_PERMISSIONS = [
  'participant.read_sensitive',
  'accessibility.read_sensitive',
  'emergency_contact.read',
  'udid.read_sensitive',
  'paper.outage.declare',
] as const;

export const STAFF_INVITE_ROLES = ['organizer', 'volunteer'] as const satisfies readonly RoleKey[];

export function permissionsFor(roleKey: RoleKey): readonly string[] {
  return ROLE_CATALOG[roleKey].permissions;
}
