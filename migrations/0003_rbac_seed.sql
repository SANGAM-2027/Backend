-- MVP role and permission catalog from API_SPECIFICATION.md section 2.2.
-- account.self.read and session.self.revoke are on every role so each account
-- can call GET /api/v1/auth/me and DELETE /api/v1/auth/sessions/current.
-- Sensitive permissions are seeded and granted to nobody.

INSERT INTO permissions (permission_key, description, sensitivity) VALUES
  ('account.self.read', 'Read the signed-in account and its linked participants.', 'normal'),
  ('session.self.revoke', 'Revoke the current session.', 'normal'),
  ('participant.self.read', 'Read the signed-in participant profile.', 'normal'),
  ('participant.self.update', 'Update the signed-in participant profile.', 'normal'),
  ('registration.self.read', 'Read registrations linked to the signed-in account.', 'normal'),
  ('qr.self.read', 'Read the signed-in participant QR display code.', 'normal'),
  ('qr.self.reissue', 'Reissue the signed-in participant QR credential.', 'normal'),
  ('food.entitlement.self.read', 'Read the signed-in participant meal entitlements.', 'normal'),
  ('volunteer.assignment.self.read', 'Read the signed-in volunteer assignments.', 'normal'),
  ('scan.verify', 'Verify an identity at an assigned station.', 'normal'),
  ('food.redemption.create', 'Record a food redemption at an assigned meal station.', 'normal'),
  ('edition.manage', 'Manage an assigned edition.', 'normal'),
  ('registration.review', 'Review registrations in an assigned edition.', 'normal'),
  ('registration.decide', 'Record eligibility decisions in an assigned edition.', 'normal'),
  ('participant.read', 'Read participant display fields in an assigned edition.', 'normal'),
  ('event.manage', 'Manage events in an assigned edition.', 'normal'),
  ('event.read_draft', 'Read draft events in an assigned edition.', 'normal'),
  ('sport.manage', 'Manage the sport catalog.', 'normal'),
  ('volunteer.manage', 'Invite and manage volunteers in an assigned edition.', 'normal'),
  ('volunteer.assignment.manage', 'Assign volunteers in an assigned edition.', 'normal'),
  ('meal.manage', 'Manage meal services in an assigned edition.', 'normal'),
  ('food.entitlement.issue', 'Issue meal entitlements in an assigned edition.', 'normal'),
  ('food.entitlement.read', 'Read meal entitlements in an assigned edition.', 'normal'),
  ('food.entitlement.revoke', 'Revoke meal entitlements in an assigned edition.', 'normal'),
  ('food.redemption.read', 'Read food redemptions in an assigned edition.', 'normal'),
  ('qr.manage', 'Reissue participant QR credentials in an assigned edition.', 'normal'),
  ('dashboard.read', 'Read organizer dashboard aggregates.', 'normal'),
  ('paper.reconciliation.manage', 'Reconcile paper meal records in an assigned edition.', 'normal'),
  ('account.manage', 'Manage staff accounts.', 'privileged'),
  ('role.manage', 'Invite organizers and grant or revoke roles.', 'privileged'),
  ('audit.read', 'Read the audit log.', 'privileged'),
  ('system.manage', 'Manage system configuration and editions.', 'privileged'),
  ('participant.read_sensitive', 'Read sensitive participant fields.', 'sensitive'),
  ('accessibility.read_sensitive', 'Read accessibility records.', 'sensitive'),
  ('emergency_contact.read', 'Read emergency contacts.', 'sensitive'),
  ('udid.read_sensitive', 'Read disability certificate numbers.', 'sensitive'),
  ('paper.outage.declare', 'Declare a paper-operation outage.', 'privileged')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO roles (role_key, display_name, description, is_system_role) VALUES
  ('participant', 'Participant', 'Athlete self-service for a linked registration.', true),
  ('volunteer', 'Volunteer', 'Scanner at an assigned station.', true),
  ('organizer', 'Organizer', 'Event staff for an assigned edition.', true),
  ('system_administrator', 'System administrator', 'Accounts, role grants, audit, and system configuration.', true)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM (
  VALUES
    ('participant', 'account.self.read'),
    ('participant', 'session.self.revoke'),
    ('participant', 'participant.self.read'),
    ('participant', 'participant.self.update'),
    ('participant', 'registration.self.read'),
    ('participant', 'qr.self.read'),
    ('participant', 'qr.self.reissue'),
    ('participant', 'food.entitlement.self.read'),
    ('volunteer', 'account.self.read'),
    ('volunteer', 'session.self.revoke'),
    ('volunteer', 'volunteer.assignment.self.read'),
    ('volunteer', 'scan.verify'),
    ('volunteer', 'food.redemption.create'),
    ('organizer', 'account.self.read'),
    ('organizer', 'session.self.revoke'),
    ('organizer', 'edition.manage'),
    ('organizer', 'registration.review'),
    ('organizer', 'registration.decide'),
    ('organizer', 'participant.read'),
    ('organizer', 'event.manage'),
    ('organizer', 'event.read_draft'),
    ('organizer', 'sport.manage'),
    ('organizer', 'volunteer.manage'),
    ('organizer', 'volunteer.assignment.manage'),
    ('organizer', 'meal.manage'),
    ('organizer', 'food.entitlement.issue'),
    ('organizer', 'food.entitlement.read'),
    ('organizer', 'food.entitlement.revoke'),
    ('organizer', 'food.redemption.read'),
    ('organizer', 'qr.manage'),
    ('organizer', 'dashboard.read'),
    ('organizer', 'paper.reconciliation.manage'),
    ('system_administrator', 'account.self.read'),
    ('system_administrator', 'session.self.revoke'),
    ('system_administrator', 'account.manage'),
    ('system_administrator', 'role.manage'),
    ('system_administrator', 'audit.read'),
    ('system_administrator', 'system.manage')
) AS seed (role_key, permission_key)
JOIN roles ON roles.role_key = seed.role_key
JOIN permissions ON permissions.permission_key = seed.permission_key
ON CONFLICT DO NOTHING;
