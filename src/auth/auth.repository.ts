import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import type { GoogleIdentity } from './google-id-token.js';

export interface BootstrapRow {
  bootstrapKey: string;
  allowlistedGoogleSubject: string;
  consumedAt: Date | null;
}

export interface AuthenticatorRow {
  userId: string;
  status: string;
  revoked: boolean;
}

export interface InvitationRow {
  id: string;
  emailNormalized: string;
  roleKey: string;
  roleId: string;
  editionId: string | null;
  createdByUserId: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

export interface SessionRow {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  userStatus: string;
}

export interface AccountRole {
  key: string;
  editionId: string | null;
}

export interface ParticipantLink {
  participantId: string;
  displayName: string;
  registrationReference: string | null;
  /** From the same latest registration as the reference; null when there is none. */
  registrationType: string | null;
  /** Team name as submitted, for team registrations only. */
  teamName: string | null;
  relationship: 'email_match';
}

export interface AccountSnapshot {
  userId: string;
  status: string;
  emailVerified: boolean;
  roles: AccountRole[];
  permissions: string[];
  participantLinks: ParticipantLink[];
}

export interface AuditInput {
  actorUserId: string;
  actorRoleKey: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  editionId?: string | null;
  requestId: string;
  changeSummary: { roleKey: string };
}

export interface AuthUnitOfWork {
  lockBootstrap(key: string): Promise<BootstrapRow | null>;
  findAuthenticator(issuer: string, subject: string): Promise<AuthenticatorRow | null>;
  insertUser(email: string): Promise<string>;
  markAuthenticated(userId: string, email: string): Promise<void>;
  insertAuthenticator(userId: string, identity: GoogleIdentity): Promise<void>;
  findRoleId(roleKey: string): Promise<string | null>;
  assignRole(input: {
    userId: string;
    roleId: string;
    editionId: string | null;
    assignedByUserId: string | null;
    reason: string;
  }): Promise<void>;
  insertAudit(input: AuditInput): Promise<string>;
  consumeBootstrap(input: {
    bootstrapKey: string;
    userId: string;
    auditId: string;
    allowlistedGoogleSubject: string;
  }): Promise<boolean>;
  linkParticipantsByEmail(userId: string, email: string): Promise<number>;
  findInvitationByDigest(digest: Buffer): Promise<InvitationRow | null>;
  acceptInvitation(id: string): Promise<boolean>;
  /** Creates the user's scanner profile on first volunteer acceptance; later calls keep the existing row. */
  ensureVolunteerProfile(userId: string, displayName: string): Promise<void>;
  insertSession(userId: string, digest: Buffer, expiresAt: Date): Promise<string>;
  findSessionByDigest(digest: Buffer): Promise<SessionRow | null>;
  revokeSession(id: string): Promise<void>;
  loadAccount(userId: string): Promise<AccountSnapshot | null>;
}

@Injectable()
export abstract class AuthRepository {
  abstract transaction<T>(work: (unit: AuthUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgAuthRepository extends AuthRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: AuthUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgAuthUnitOfWork(query)));
  }
}

export class PgAuthUnitOfWork implements AuthUnitOfWork {
  constructor(private readonly query: SqlQuery) {}

  async lockBootstrap(key: string): Promise<BootstrapRow | null> {
    const result = await this.query<BootstrapSql>(
      `SELECT bootstrap_key, allowlisted_google_subject, consumed_at
       FROM system_bootstrap_state
       WHERE bootstrap_key = $1
       FOR UPDATE`,
      [key],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      bootstrapKey: row.bootstrap_key,
      allowlistedGoogleSubject: row.allowlisted_google_subject,
      consumedAt: row.consumed_at,
    };
  }

  async findAuthenticator(issuer: string, subject: string): Promise<AuthenticatorRow | null> {
    const result = await this.query<AuthenticatorSql>(
      `SELECT u.id AS user_id, u.status, a.revoked_at
       FROM user_authenticators a
       JOIN users u ON u.id = a.user_id
       WHERE a.issuer = $1 AND a.provider_subject = $2
       FOR UPDATE OF u`,
      [issuer, subject],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { userId: row.user_id, status: row.status, revoked: row.revoked_at !== null };
  }

  async insertUser(email: string): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO users (status, primary_email, primary_email_verified_at, last_authenticated_at)
       VALUES ('active', $1, now(), now())
       RETURNING id`,
      [email],
    );
    return requiredId(result.rows[0]);
  }

  async markAuthenticated(userId: string, email: string): Promise<void> {
    await this.query(
      `UPDATE users
       SET last_authenticated_at = now(),
           updated_at = now(),
           primary_email = COALESCE(primary_email, $2),
           primary_email_verified_at = COALESCE(primary_email_verified_at, now())
       WHERE id = $1`,
      [userId, email],
    );
  }

  async insertAuthenticator(userId: string, identity: GoogleIdentity): Promise<void> {
    await this.query(
      `INSERT INTO user_authenticators (
         user_id, method, issuer, provider_subject, email_at_link, email_verified_at, last_used_at
       ) VALUES ($1, 'google_oauth', $2, $3, $4, now(), now())`,
      [userId, identity.issuer, identity.subject, identity.email],
    );
  }

  async findRoleId(roleKey: string): Promise<string | null> {
    const result = await this.query<IdSql>('SELECT id FROM roles WHERE role_key = $1', [roleKey]);
    return result.rows[0]?.id ?? null;
  }

  async assignRole(input: {
    userId: string;
    roleId: string;
    editionId: string | null;
    assignedByUserId: string | null;
    reason: string;
  }): Promise<void> {
    try {
      await this.query(
        `INSERT INTO user_role_assignments (user_id, role_id, edition_id, assigned_by_user_id, reason)
         SELECT $1, $2, $3, $4, $5
         WHERE NOT EXISTS (
           SELECT 1
           FROM user_role_assignments existing
           WHERE existing.user_id = $1
             AND existing.role_id = $2
             AND existing.revoked_at IS NULL
             AND existing.edition_id IS NOT DISTINCT FROM $3
         )`,
        [input.userId, input.roleId, input.editionId, input.assignedByUserId, input.reason],
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }

  async insertAudit(input: AuditInput): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO audit_logs (
         occurred_at, actor_user_id, actor_role_key, action, resource_type, resource_id,
         edition_id, outcome, request_id, change_summary
       ) VALUES (now(), $1, $2, $3, $4, $5, $6, 'success', $7, $8::jsonb)
       RETURNING id`,
      [
        input.actorUserId,
        input.actorRoleKey,
        input.action,
        input.resourceType,
        input.resourceId ?? null,
        input.editionId ?? null,
        input.requestId,
        JSON.stringify(input.changeSummary),
      ],
    );
    return requiredId(result.rows[0]);
  }

  async consumeBootstrap(input: {
    bootstrapKey: string;
    userId: string;
    auditId: string;
    allowlistedGoogleSubject: string;
  }): Promise<boolean> {
    const result = await this.query(
      `UPDATE system_bootstrap_state
       SET consumed_at = now(),
           consumed_by_user_id = $2,
           audit_log_id = $3,
           allowlisted_google_subject = $4
       WHERE bootstrap_key = $1
         AND consumed_at IS NULL`,
      [input.bootstrapKey, input.userId, input.auditId, input.allowlistedGoogleSubject],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async linkParticipantsByEmail(userId: string, email: string): Promise<number> {
    const locked = await this.query<IdSql>(
      `SELECT p.id
       FROM participants p
       WHERE (
         (p.primary_email IS NOT NULL AND lower(btrim(p.primary_email)) = $1)
         OR EXISTS (
           SELECT 1
           FROM participant_registrations r
           WHERE r.participant_id = p.id
             AND r.applicant_email IS NOT NULL
             AND lower(btrim(r.applicant_email)) = $1
         )
       )
       AND NOT EXISTS (
         SELECT 1
         FROM participant_account_links l
         WHERE l.participant_id = p.id
           AND l.revoked_at IS NULL
       )
       ORDER BY p.id
       FOR UPDATE OF p`,
      [email],
    );
    const ids = locked.rows.map((row) => row.id);
    if (ids.length === 0) return 0;
    await this.query(
      `INSERT INTO participant_account_links (
         user_id, participant_id, relationship_type, is_primary, verified_at
       )
       SELECT
         $1,
         picked.participant_id,
         'email_match',
         picked.ordinal = 1 AND NOT EXISTS (
           SELECT 1
           FROM participant_account_links existing
           WHERE existing.user_id = $1
             AND existing.revoked_at IS NULL
             AND existing.is_primary
         ),
         now()
       FROM unnest($2::uuid[]) WITH ORDINALITY AS picked(participant_id, ordinal)`,
      [userId, ids],
    );
    return ids.length;
  }

  async findInvitationByDigest(digest: Buffer): Promise<InvitationRow | null> {
    const result = await this.query<InvitationSql>(
      `SELECT i.id, i.email_normalized, i.edition_id, i.created_by_user_id, i.expires_at,
              i.accepted_at, i.revoked_at, i.role_id, r.role_key
       FROM staff_invitations i
       JOIN roles r ON r.id = i.role_id
       WHERE i.token_digest = $1
       FOR UPDATE OF i`,
      [digest],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      emailNormalized: row.email_normalized,
      roleKey: row.role_key,
      roleId: row.role_id,
      editionId: row.edition_id,
      createdByUserId: row.created_by_user_id,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
      revokedAt: row.revoked_at,
    };
  }

  async acceptInvitation(id: string): Promise<boolean> {
    const result = await this.query(
      `UPDATE staff_invitations
       SET accepted_at = now()
       WHERE id = $1
         AND accepted_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > now()`,
      [id],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async ensureVolunteerProfile(userId: string, displayName: string): Promise<void> {
    await this.query(
      `INSERT INTO volunteer_profiles (user_id, display_name, status)
       VALUES ($1, $2, 'active')
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, displayName],
    );
  }

  async insertSession(userId: string, digest: Buffer, expiresAt: Date): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO user_sessions (user_id, token_digest, expires_at)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [userId, digest, expiresAt],
    );
    return requiredId(result.rows[0]);
  }

  async findSessionByDigest(digest: Buffer): Promise<SessionRow | null> {
    const result = await this.query<SessionSql>(
      `SELECT s.id, s.user_id, s.expires_at, s.revoked_at, u.status AS user_status
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_digest = $1
       FOR UPDATE OF s`,
      [digest],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      userStatus: row.user_status,
    };
  }

  async revokeSession(id: string): Promise<void> {
    await this.query(
      `UPDATE user_sessions
       SET revoked_at = now()
       WHERE id = $1 AND revoked_at IS NULL`,
      [id],
    );
  }

  async loadAccount(userId: string): Promise<AccountSnapshot | null> {
    const users = await this.query<UserSql>(
      `SELECT id, status, primary_email_verified_at IS NOT NULL AS email_verified
       FROM users
       WHERE id = $1`,
      [userId],
    );
    const user = users.rows[0];
    if (!user) return null;

    const roles = await this.query<RoleSql>(
      `SELECT r.role_key, ura.edition_id
       FROM user_role_assignments ura
       JOIN roles r ON r.id = ura.role_id
       WHERE ura.user_id = $1
         AND ura.revoked_at IS NULL
         AND (ura.expires_at IS NULL OR ura.expires_at > now())
       ORDER BY r.role_key, ura.edition_id NULLS FIRST`,
      [userId],
    );
    const permissions = await this.query<PermissionSql>(
      `SELECT DISTINCT p.permission_key
       FROM user_role_assignments ura
       JOIN role_permissions rp ON rp.role_id = ura.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ura.user_id = $1
         AND ura.revoked_at IS NULL
         AND (ura.expires_at IS NULL OR ura.expires_at > now())`,
      [userId],
    );
    const links = await this.query<LinkSql>(
      `SELECT p.id AS participant_id, p.display_name, l.relationship_type,
              latest.registration_reference, latest.registration_type, latest.team_name
       FROM participant_account_links l
       JOIN participants p ON p.id = l.participant_id
       LEFT JOIN LATERAL (
         SELECT reg.registration_reference, reg.registration_type,
                COALESCE(
                  (SELECT t.team_name FROM teams t WHERE t.registration_id = reg.id ORDER BY t.created_at LIMIT 1),
                  reg.team_name_submitted
                ) AS team_name
         FROM participant_registrations reg
         WHERE reg.participant_id = p.id
         ORDER BY reg.submitted_at DESC NULLS LAST, reg.created_at DESC
         LIMIT 1
       ) latest ON true
       WHERE l.user_id = $1 AND l.revoked_at IS NULL
       ORDER BY l.created_at, p.id`,
      [userId],
    );

    return {
      userId: user.id,
      status: user.status,
      emailVerified: user.email_verified,
      roles: roles.rows.map((row) => ({ key: row.role_key, editionId: row.edition_id })),
      permissions: permissions.rows.map((row) => row.permission_key),
      participantLinks: links.rows.map((row) => ({
        participantId: row.participant_id,
        displayName: row.display_name,
        registrationReference: row.registration_reference,
        registrationType: row.registration_type,
        teamName: row.registration_type === 'team' ? row.team_name : null,
        relationship: 'email_match',
      })),
    };
  }
}

function requiredId(row: IdSql | undefined): string {
  if (!row) throw new Error('Insert did not return an id.');
  return row.id;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

interface IdSql extends QueryResultRow {
  id: string;
}

interface BootstrapSql extends QueryResultRow {
  bootstrap_key: string;
  allowlisted_google_subject: string;
  consumed_at: Date | null;
}

interface AuthenticatorSql extends QueryResultRow {
  user_id: string;
  status: string;
  revoked_at: Date | null;
}

interface InvitationSql extends QueryResultRow {
  id: string;
  email_normalized: string;
  edition_id: string | null;
  created_by_user_id: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  role_id: string;
  role_key: string;
}

interface SessionSql extends QueryResultRow {
  id: string;
  user_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  user_status: string;
}

interface UserSql extends QueryResultRow {
  id: string;
  status: string;
  email_verified: boolean;
}

interface RoleSql extends QueryResultRow {
  role_key: string;
  edition_id: string | null;
}

interface PermissionSql extends QueryResultRow {
  permission_key: string;
}

interface LinkSql extends QueryResultRow {
  participant_id: string;
  display_name: string;
  relationship_type: string;
  registration_reference: string | null;
  registration_type: string | null;
  team_name: string | null;
}
