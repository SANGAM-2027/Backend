import { randomUUID } from 'node:crypto';
import { BOOTSTRAP_SUBJECT_PLACEHOLDER } from '../config/env.js';
import type { GoogleIdentity } from './google-id-token.js';
import { ROLE_CATALOG, type RoleKey } from './role-catalog.js';
import { digestSecret, safeEqualBuffers } from './session-token.js';
import {
  AuthRepository,
  type AccountSnapshot,
  type AuditInput,
  type AuthenticatorRow,
  type AuthUnitOfWork,
  type BootstrapRow,
  type InvitationRow,
  type SessionRow,
} from './auth.repository.js';

interface MemoryUser {
  id: string;
  status: string;
  email: string | null;
  emailVerified: boolean;
}

interface MemoryParticipant {
  id: string;
  displayName: string;
  email: string | null;
}

interface MemoryRegistration {
  participantId: string;
  email: string | null;
  reference: string;
  registrationType?: string;
  teamName?: string | null;
  submittedAt: Date | null;
  createdAt: Date;
}

interface MemoryLink {
  userId: string;
  participantId: string;
  revoked: boolean;
  isPrimary: boolean;
  createdAt: Date;
}

interface MemoryInvitation {
  id: string;
  emailNormalized: string;
  roleKey: string;
  roleId: string;
  editionId: string | null;
  createdByUserId: string;
  digestHex: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

interface MemorySession {
  id: string;
  userId: string;
  digestHex: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

interface MemoryAudit {
  id: string;
  action: string;
}

/** Lets HTTP tests mirror rows that other in-memory repositories read. */
export interface MemoryAuthHooks {
  onVolunteerProfile?(row: { id: string; userId: string; displayName: string }): void;
  onRoleAssigned?(row: { userId: string; roleKey: string; editionId: string | null }): void;
}

interface MemoryState {
  volunteerProfiles: { id: string; userId: string; displayName: string }[];
  bootstrap: BootstrapRow;
  users: MemoryUser[];
  authenticators: { userId: string; issuer: string; subject: string; revoked: boolean }[];
  assignments: { userId: string; roleKey: string; roleId: string; editionId: string | null; revoked: boolean }[];
  participants: MemoryParticipant[];
  registrations: MemoryRegistration[];
  links: MemoryLink[];
  invitations: MemoryInvitation[];
  sessions: MemorySession[];
  audits: MemoryAudit[];
}

const ROLE_IDS: Record<RoleKey, string> = {
  participant: '00000000-0000-4000-8000-000000000011',
  volunteer: '00000000-0000-4000-8000-000000000012',
  organizer: '00000000-0000-4000-8000-000000000013',
  system_administrator: '00000000-0000-4000-8000-000000000014',
};

/** In-memory persistence for unit and HTTP tests. Production uses PgAuthRepository. */
export class MemoryAuthRepository extends AuthRepository {
  constructor(private readonly hooks: MemoryAuthHooks = {}) {
    super();
  }

  private state: MemoryState = {
    volunteerProfiles: [],
    bootstrap: {
      bootstrapKey: 'sangam-initial',
      allowlistedGoogleSubject: BOOTSTRAP_SUBJECT_PLACEHOLDER,
      consumedAt: null,
    },
    users: [],
    authenticators: [],
    assignments: [],
    participants: [],
    registrations: [],
    links: [],
    invitations: [],
    sessions: [],
    audits: [],
  };

  async transaction<T>(work: (unit: AuthUnitOfWork) => Promise<T>): Promise<T> {
    const snapshot = structuredClone(this.state);
    try {
      return await work(new MemoryAuthUnit(this.state, this.hooks));
    } catch (error) {
      this.state = snapshot;
      throw error;
    }
  }

  seedParticipant(input: {
    displayName: string;
    email?: string | null;
    registrationEmail?: string | null;
    registrationReference?: string;
    registrationType?: string;
    teamName?: string | null;
  }): string {
    const id = randomUUID();
    this.state.participants.push({
      id,
      displayName: input.displayName,
      email: input.email ? input.email.trim().toLowerCase() : null,
    });
    if (input.registrationReference) {
      this.state.registrations.push({
        participantId: id,
        email: input.registrationEmail ? input.registrationEmail.trim().toLowerCase() : null,
        reference: input.registrationReference,
        registrationType: input.registrationType ?? 'individual',
        teamName: input.teamName ?? null,
        submittedAt: new Date(),
        createdAt: new Date(),
      });
    }
    return id;
  }

  seedInvitation(input: {
    email: string;
    roleKey: RoleKey;
    token: string;
    editionId?: string | null;
    createdByUserId?: string;
    expiresAt?: Date;
    acceptedAt?: Date | null;
    revokedAt?: Date | null;
  }): void {
    this.state.invitations.push({
      id: randomUUID(),
      emailNormalized: input.email.trim().toLowerCase(),
      roleKey: input.roleKey,
      roleId: ROLE_IDS[input.roleKey],
      editionId: input.editionId ?? null,
      createdByUserId: input.createdByUserId ?? '00000000-0000-4000-8000-0000000000aa',
      digestHex: digestSecret(input.token).toString('hex'),
      expiresAt: input.expiresAt ?? new Date(Date.now() + 86_400_000),
      acceptedAt: input.acceptedAt ?? null,
      revokedAt: input.revokedAt ?? null,
    });
  }

  /** Accepts an invitation stored by another repository, which keeps only the token digest. */
  seedInvitationDigest(input: {
    id: string;
    emailNormalized: string;
    roleKey: RoleKey;
    editionId: string | null;
    createdByUserId: string;
    digestHex: string;
    expiresAt: Date;
  }): void {
    this.state.invitations.push({
      id: input.id,
      emailNormalized: input.emailNormalized,
      roleKey: input.roleKey,
      roleId: ROLE_IDS[input.roleKey],
      editionId: input.editionId,
      createdByUserId: input.createdByUserId,
      digestHex: input.digestHex,
      expiresAt: input.expiresAt,
      acceptedAt: null,
      revokedAt: null,
    });
  }

  userEmail(userId: string): string | null {
    return this.state.users.find((row) => row.id === userId)?.email ?? null;
  }

  setUserStatus(userId: string, status: string): void {
    const user = this.state.users.find((row) => row.id === userId);
    if (user) user.status = status;
  }

  userCount(): number {
    return this.state.users.length;
  }

  bootstrapSubject(): string {
    return this.state.bootstrap.allowlistedGoogleSubject;
  }

  bootstrapConsumed(): boolean {
    return this.state.bootstrap.consumedAt !== null;
  }

  setAllowlistedSubject(subject: string): void {
    this.state.bootstrap.allowlistedGoogleSubject = subject;
  }

  auditActions(): string[] {
    return this.state.audits.map((row) => row.action);
  }

  volunteerProfileCount(): number {
    return this.state.volunteerProfiles.length;
  }
}

class MemoryAuthUnit implements AuthUnitOfWork {
  constructor(
    private readonly state: MemoryState,
    private readonly hooks: MemoryAuthHooks,
  ) {}

  async lockBootstrap(key: string): Promise<BootstrapRow | null> {
    if (this.state.bootstrap.bootstrapKey !== key) return null;
    return { ...this.state.bootstrap, consumedAt: this.state.bootstrap.consumedAt };
  }

  async findAuthenticator(issuer: string, subject: string): Promise<AuthenticatorRow | null> {
    const row = this.state.authenticators.find((item) => item.issuer === issuer && item.subject === subject);
    if (!row) return null;
    const user = this.state.users.find((item) => item.id === row.userId);
    if (!user) return null;
    return { userId: user.id, status: user.status, revoked: row.revoked };
  }

  async insertUser(email: string): Promise<string> {
    const id = randomUUID();
    this.state.users.push({ id, status: 'active', email, emailVerified: true });
    return id;
  }

  async markAuthenticated(userId: string, email: string): Promise<void> {
    const user = this.state.users.find((item) => item.id === userId);
    if (!user) return;
    if (!user.email) user.email = email;
    user.emailVerified = user.emailVerified || true;
  }

  async insertAuthenticator(userId: string, identity: GoogleIdentity): Promise<void> {
    this.state.authenticators.push({
      userId,
      issuer: identity.issuer,
      subject: identity.subject,
      revoked: false,
    });
  }

  async findRoleId(roleKey: string): Promise<string | null> {
    if (!(roleKey in ROLE_CATALOG)) return null;
    return ROLE_IDS[roleKey as RoleKey];
  }

  async assignRole(input: {
    userId: string;
    roleId: string;
    editionId: string | null;
    assignedByUserId: string | null;
    reason: string;
  }): Promise<void> {
    const roleKey = (Object.keys(ROLE_IDS) as RoleKey[]).find((key) => ROLE_IDS[key] === input.roleId);
    if (!roleKey) return;
    const exists = this.state.assignments.some(
      (row) =>
        row.userId === input.userId &&
        row.roleId === input.roleId &&
        !row.revoked &&
        row.editionId === input.editionId,
    );
    if (exists) return;
    this.state.assignments.push({
      userId: input.userId,
      roleKey,
      roleId: input.roleId,
      editionId: input.editionId,
      revoked: false,
    });
    this.hooks.onRoleAssigned?.({ userId: input.userId, roleKey, editionId: input.editionId });
  }

  async ensureVolunteerProfile(userId: string, displayName: string): Promise<void> {
    if (this.state.volunteerProfiles.some((row) => row.userId === userId)) return;
    const row = { id: randomUUID(), userId, displayName };
    this.state.volunteerProfiles.push(row);
    this.hooks.onVolunteerProfile?.(row);
  }

  async insertAudit(input: AuditInput): Promise<string> {
    const id = randomUUID();
    this.state.audits.push({ id, action: input.action });
    return id;
  }

  async consumeBootstrap(input: {
    bootstrapKey: string;
    userId: string;
    auditId: string;
    allowlistedGoogleSubject: string;
  }): Promise<boolean> {
    if (this.state.bootstrap.bootstrapKey !== input.bootstrapKey || this.state.bootstrap.consumedAt) return false;
    this.state.bootstrap.consumedAt = new Date();
    this.state.bootstrap.allowlistedGoogleSubject = input.allowlistedGoogleSubject;
    return true;
  }

  async linkParticipantsByEmail(userId: string, email: string): Promise<number> {
    const ids = this.state.participants
      .filter((participant) => {
        const matchesParticipant = participant.email === email;
        const matchesRegistration = this.state.registrations.some(
          (registration) => registration.participantId === participant.id && registration.email === email,
        );
        const linked = this.state.links.some((link) => link.participantId === participant.id && !link.revoked);
        return (matchesParticipant || matchesRegistration) && !linked;
      })
      .map((participant) => participant.id)
      .sort();
    if (ids.length === 0) return 0;
    const hasPrimary = this.state.links.some((link) => link.userId === userId && !link.revoked && link.isPrimary);
    ids.forEach((participantId, index) => {
      this.state.links.push({
        userId,
        participantId,
        revoked: false,
        isPrimary: !hasPrimary && index === 0,
        createdAt: new Date(),
      });
    });
    return ids.length;
  }

  async findInvitationByDigest(digest: Buffer): Promise<InvitationRow | null> {
    const row = this.state.invitations.find((item) =>
      safeEqualBuffers(Buffer.from(item.digestHex, 'hex'), digest),
    );
    if (!row) return null;
    return {
      id: row.id,
      emailNormalized: row.emailNormalized,
      roleKey: row.roleKey,
      roleId: row.roleId,
      editionId: row.editionId,
      createdByUserId: row.createdByUserId,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      revokedAt: row.revokedAt,
    };
  }

  async acceptInvitation(id: string): Promise<boolean> {
    const row = this.state.invitations.find((item) => item.id === id);
    if (!row || row.acceptedAt || row.revokedAt || row.expiresAt <= new Date()) return false;
    row.acceptedAt = new Date();
    return true;
  }

  async insertSession(userId: string, digest: Buffer, expiresAt: Date): Promise<string> {
    const id = randomUUID();
    this.state.sessions.push({ id, userId, digestHex: digest.toString('hex'), expiresAt, revokedAt: null });
    return id;
  }

  async findSessionByDigest(digest: Buffer): Promise<SessionRow | null> {
    const row = this.state.sessions.find((item) => safeEqualBuffers(Buffer.from(item.digestHex, 'hex'), digest));
    if (!row) return null;
    const user = this.state.users.find((item) => item.id === row.userId);
    if (!user) return null;
    return {
      id: row.id,
      userId: row.userId,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      userStatus: user.status,
    };
  }

  async revokeSession(id: string): Promise<void> {
    const row = this.state.sessions.find((item) => item.id === id);
    if (row && !row.revokedAt) row.revokedAt = new Date();
  }

  async loadAccount(userId: string): Promise<AccountSnapshot | null> {
    const user = this.state.users.find((item) => item.id === userId);
    if (!user) return null;
    const assignments = this.state.assignments.filter((row) => row.userId === userId && !row.revoked);
    const permissions = new Set<string>();
    for (const assignment of assignments) {
      if (!(assignment.roleKey in ROLE_CATALOG)) continue;
      for (const permission of ROLE_CATALOG[assignment.roleKey as RoleKey].permissions) permissions.add(permission);
    }
    const links = this.state.links
      .filter((link) => link.userId === userId && !link.revoked)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
    return {
      userId,
      status: user.status,
      emailVerified: user.emailVerified,
      roles: assignments
        .map((row) => ({ key: row.roleKey, editionId: row.editionId }))
        .sort((left, right) => left.key.localeCompare(right.key)),
      permissions: [...permissions],
      participantLinks: links.flatMap((link) => {
        const participant = this.state.participants.find((item) => item.id === link.participantId);
        if (!participant) return [];
        const registration = this.state.registrations
          .filter((item) => item.participantId === participant.id)
          .sort((left, right) => (right.submittedAt?.getTime() ?? 0) - (left.submittedAt?.getTime() ?? 0))[0];
        return [
          {
            participantId: participant.id,
            displayName: participant.displayName,
            registrationReference: registration?.reference ?? null,
            registrationType: registration?.registrationType ?? null,
            teamName: registration?.registrationType === 'team' ? (registration.teamName ?? null) : null,
            relationship: 'email_match' as const,
          },
        ];
      }),
    };
  }
}
