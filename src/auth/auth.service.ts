import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BOOTSTRAP_SUBJECT_PLACEHOLDER, type Env } from '../config/env.js';
import { DatabaseNotConfiguredError } from '../database/database.service.js';
import { accountDisabled, ApiProblem, forbidden, unavailable, unauthenticated } from '../http/api-problem.js';
import { AuthRepository, type AccountSnapshot, type AuthUnitOfWork } from './auth.repository.js';
import { GoogleIdTokenVerifier, GoogleTokenError, type GoogleIdentity } from './google-id-token.js';
import { STAFF_INVITE_ROLES, type RoleKey } from './role-catalog.js';
import { digestSecret, randomToken, safeEqual } from './session-token.js';

export interface AccountResponse {
  userId: string;
  status: string;
  verifiedIdentifiers: { email: boolean };
  roles: { key: string; editionId: string | null }[];
  participantLinks: {
    participantId: string;
    displayName: string;
    registrationReference: string | null;
    registrationType: string | null;
    teamName: string | null;
    relationship: 'email_match';
  }[];
}

export interface IssuedSession {
  sessionToken: string;
  csrfToken: string;
  expiresAt: string;
  maxAgeMs: number;
}

export interface AuthContext {
  sessionId: string;
  userId: string;
  status: string;
  roles: { key: string; editionId: string | null }[];
  permissions: Set<string>;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly repository: AuthRepository,
    private readonly google: GoogleIdTokenVerifier,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async claimBootstrap(input: {
    bootstrapToken: string | undefined;
    idToken: string;
    requestId: string;
  }): Promise<{ account: AccountResponse; session: IssuedSession }> {
    const configured = this.config.get('BOOTSTRAP_TOKEN', { infer: true });
    if (!configured) {
      throw unavailable('Initial administrator claim is not configured.', false);
    }
    if (!input.bootstrapToken || !safeEqual(input.bootstrapToken, configured)) {
      throw new ApiProblem(403, 'FORBIDDEN', 'Request blocked', 'Bootstrap claim was rejected.');
    }
    const identity = await this.verifyGoogle(input.idToken);
    const override = this.config.get('BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT', { infer: true });
    const bootstrapKey = this.config.get('BOOTSTRAP_KEY', { infer: true });

    return this.transact(async (unit) => {
      const row = await unit.lockBootstrap(bootstrapKey);
      if (!row) throw unavailable('Initial administrator claim is not configured.', false);
      if (row.consumedAt) {
        throw new ApiProblem(
          409,
          'BOOTSTRAP_CONSUMED',
          'Bootstrap already used',
          'The initial administrator has already been claimed.',
        );
      }
      const allowlist = resolveAllowlist(row.allowlistedGoogleSubject, override);
      if (allowlist.kind === 'placeholder') {
        this.logger.warn('Bootstrap allowlist is still the seed placeholder.');
        throw unavailable('Initial administrator claim is not configured.', false);
      }
      if (allowlist.kind === 'conflict') {
        this.logger.warn('Bootstrap allowlist override does not match the stored subject.');
        throw unavailable('Initial administrator claim is not configured.', false);
      }
      if (identity.subject !== allowlist.subject) {
        throw new ApiProblem(403, 'FORBIDDEN', 'Request blocked', 'Bootstrap claim was rejected.');
      }

      const userId = await this.upsertGoogleUser(unit, identity);
      await this.assignRole(unit, userId, 'system_administrator', null, null, 'bootstrap');
      const auditId = await unit.insertAudit({
        actorUserId: userId,
        actorRoleKey: 'system_administrator',
        action: 'bootstrap.admin_claimed',
        resourceType: 'system_bootstrap_state',
        requestId: input.requestId,
        changeSummary: { roleKey: 'system_administrator' },
      });
      const consumed = await unit.consumeBootstrap({
        bootstrapKey,
        userId,
        auditId,
        allowlistedGoogleSubject: identity.subject,
      });
      if (!consumed) {
        throw new ApiProblem(
          409,
          'BOOTSTRAP_CONSUMED',
          'Bootstrap already used',
          'The initial administrator has already been claimed.',
        );
      }
      const session = await this.issueSession(unit, userId);
      const account = await this.requireAccount(unit, userId);
      return { account: toAccountResponse(account), session };
    });
  }

  async signInWithGoogle(input: {
    idToken: string;
    invitationToken?: string;
    requestId: string;
  }): Promise<{ account: AccountResponse; session: IssuedSession }> {
    const identity = await this.verifyGoogle(input.idToken);
    const invitationDigest = input.invitationToken ? digestSecret(input.invitationToken) : null;

    return this.transact(async (unit) => {
      const invitation = invitationDigest ? await unit.findInvitationByDigest(invitationDigest) : null;
      if (invitationDigest) {
        if (
          !invitation ||
          invitation.acceptedAt ||
          invitation.revokedAt ||
          invitation.expiresAt.getTime() <= Date.now()
        ) {
          throw new ApiProblem(400, 'INVITATION_INVALID', 'Invitation invalid', 'This invitation cannot be used.');
        }
        if (invitation.emailNormalized !== identity.email) {
          throw new ApiProblem(
            409,
            'INVITATION_EMAIL_MISMATCH',
            'Invitation email mismatch',
            'Sign in with the Google account invited for this role.',
          );
        }
        if (!STAFF_INVITE_ROLES.includes(invitation.roleKey as (typeof STAFF_INVITE_ROLES)[number])) {
          throw new ApiProblem(
            422,
            'DOMAIN_RULE_VIOLATION',
            'Invitation cannot be accepted',
            'This invitation does not grant an operational role.',
          );
        }
      }

      const existing = await unit.findAuthenticator(identity.issuer, identity.subject);
      let userId: string;
      if (!existing) {
        userId = await unit.insertUser(identity.email);
        await unit.insertAuthenticator(userId, identity);
        if (!invitation) {
          await this.assignRole(unit, userId, 'participant', null, null, 'athlete_signup');
        }
      } else {
        if (existing.revoked || existing.status !== 'active') throw accountDisabled();
        userId = existing.userId;
        await unit.markAuthenticated(userId, identity.email);
      }

      const linked = await unit.linkParticipantsByEmail(userId, identity.email);
      if (linked > 0) {
        await this.assignRole(unit, userId, 'participant', null, null, 'email_match');
      }

      if (invitation) {
        await this.assignRole(
          unit,
          userId,
          invitation.roleKey as RoleKey,
          invitation.editionId,
          invitation.createdByUserId,
          'invitation_accepted',
        );
        const accepted = await unit.acceptInvitation(invitation.id);
        if (!accepted) {
          throw new ApiProblem(409, 'CONFLICT', 'Invitation already used', 'This invitation cannot be used.');
        }
        if (invitation.roleKey === 'volunteer') {
          // The staff label organizers see; it is not a participant profile.
          await unit.ensureVolunteerProfile(userId, invitation.emailNormalized);
        }
        await unit.insertAudit({
          actorUserId: userId,
          actorRoleKey: invitation.roleKey,
          action: 'invitation.accepted',
          resourceType: 'staff_invitation',
          resourceId: invitation.id,
          editionId: invitation.editionId,
          requestId: input.requestId,
          changeSummary: { roleKey: invitation.roleKey },
        });
      }

      const session = await this.issueSession(unit, userId);
      const account = await this.requireAccount(unit, userId);
      return { account: toAccountResponse(account), session };
    });
  }

  async authenticate(
    sessionToken: string | undefined,
    failure: 'UNAUTHENTICATED' | 'SESSION_INVALID',
  ): Promise<AuthContext> {
    if (!sessionToken) throw unauthenticated(failure);
    const digest = digestSecret(sessionToken);
    return this.transact(async (unit) => {
      const session = await unit.findSessionByDigest(digest);
      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw unauthenticated(failure);
      }
      if (session.userStatus !== 'active') throw accountDisabled();
      const account = await unit.loadAccount(session.userId);
      if (!account || account.status !== 'active') throw accountDisabled();
      return {
        sessionId: session.id,
        userId: account.userId,
        status: account.status,
        roles: account.roles,
        permissions: new Set(account.permissions),
      };
    });
  }

  async readAccount(userId: string): Promise<AccountResponse> {
    return this.transact(async (unit) => {
      const account = await unit.loadAccount(userId);
      if (!account) throw unauthenticated();
      if (account.status !== 'active') throw accountDisabled();
      return toAccountResponse(account);
    });
  }

  async refreshSession(sessionToken: string): Promise<IssuedSession> {
    const digest = digestSecret(sessionToken);
    return this.transact(async (unit) => {
      const session = await unit.findSessionByDigest(digest);
      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw unauthenticated('SESSION_INVALID');
      }
      if (session.userStatus !== 'active') throw accountDisabled();
      await unit.revokeSession(session.id);
      return this.issueSession(unit, session.userId);
    });
  }

  async revokeSession(sessionToken: string): Promise<void> {
    const digest = digestSecret(sessionToken);
    await this.transact(async (unit) => {
      const session = await unit.findSessionByDigest(digest);
      if (!session || session.revokedAt) return;
      if (session.userStatus !== 'active') throw accountDisabled();
      const account = await unit.loadAccount(session.userId);
      if (!account?.permissions.includes('session.self.revoke')) throw forbidden();
      await unit.revokeSession(session.id);
    });
  }

  private async upsertGoogleUser(unit: AuthUnitOfWork, identity: GoogleIdentity): Promise<string> {
    const existing = await unit.findAuthenticator(identity.issuer, identity.subject);
    if (!existing) {
      const userId = await unit.insertUser(identity.email);
      await unit.insertAuthenticator(userId, identity);
      return userId;
    }
    if (existing.revoked || existing.status !== 'active') throw accountDisabled();
    await unit.markAuthenticated(existing.userId, identity.email);
    return existing.userId;
  }

  private async assignRole(
    unit: AuthUnitOfWork,
    userId: string,
    roleKey: RoleKey,
    editionId: string | null,
    assignedByUserId: string | null,
    reason: string,
  ): Promise<void> {
    const roleId = await unit.findRoleId(roleKey);
    if (!roleId) {
      this.logger.error(`Role catalog is missing ${roleKey}.`);
      throw unavailable();
    }
    await unit.assignRole({ userId, roleId, editionId, assignedByUserId, reason });
  }

  private async issueSession(unit: AuthUnitOfWork, userId: string): Promise<IssuedSession> {
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const maxAgeMs = this.config.get('SESSION_TTL_SECONDS', { infer: true }) * 1000;
    const expiresAt = new Date(Date.now() + maxAgeMs);
    await unit.insertSession(userId, digestSecret(sessionToken), expiresAt);
    return { sessionToken, csrfToken, expiresAt: expiresAt.toISOString(), maxAgeMs };
  }

  private async requireAccount(unit: AuthUnitOfWork, userId: string): Promise<AccountSnapshot> {
    const account = await unit.loadAccount(userId);
    if (!account) throw unavailable();
    return account;
  }

  private async verifyGoogle(idToken: string): Promise<GoogleIdentity> {
    try {
      return await this.google.verify(idToken);
    } catch (error) {
      if (error instanceof GoogleTokenError) {
        throw new ApiProblem(401, 'GOOGLE_AUTH_FAILED', 'Google sign-in failed', 'Google sign-in could not be verified.');
      }
      throw error;
    }
  }

  private async transact<T>(work: (unit: AuthUnitOfWork) => Promise<T>): Promise<T> {
    try {
      return await this.repository.transaction(work);
    } catch (error) {
      if (error instanceof DatabaseNotConfiguredError) throw unavailable();
      throw error;
    }
  }
}

function resolveAllowlist(
  stored: string,
  override: string | undefined,
): { kind: 'ok'; subject: string } | { kind: 'placeholder' } | { kind: 'conflict' } {
  if (override === BOOTSTRAP_SUBJECT_PLACEHOLDER) return { kind: 'conflict' };
  if (override) {
    if (stored !== BOOTSTRAP_SUBJECT_PLACEHOLDER && stored !== override) return { kind: 'conflict' };
    return { kind: 'ok', subject: override };
  }
  if (stored === BOOTSTRAP_SUBJECT_PLACEHOLDER) return { kind: 'placeholder' };
  return { kind: 'ok', subject: stored };
}

function toAccountResponse(account: AccountSnapshot): AccountResponse {
  return {
    userId: account.userId,
    status: account.status,
    verifiedIdentifiers: { email: account.emailVerified },
    roles: account.roles,
    participantLinks: account.participantLinks,
  };
}
