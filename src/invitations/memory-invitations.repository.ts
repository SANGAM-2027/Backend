import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, type MemoryInvitation, type MemoryState } from '../database/memory-database.js';
import { InvitationsRepository, type InvitationsUnitOfWork, type NewInvitation } from './invitations.repository.js';

export interface MemoryInvitationsOptions {
  /** Resolves a user's primary email; HTTP tests pass the auth repository's lookup. */
  userEmail?: (userId: string) => string | null;
  /** Called for each inserted invitation so HTTP tests can accept it through the auth repository. */
  onInsert?: (invitation: MemoryInvitation) => void;
}

/** In-memory persistence for unit and HTTP tests. Production uses PgInvitationsRepository. */
export class MemoryInvitationsRepository extends InvitationsRepository {
  constructor(
    readonly database = new MemoryDatabase(),
    private readonly options: MemoryInvitationsOptions = {},
  ) {
    super();
  }

  transaction<T>(work: (unit: InvitationsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryInvitationsUnit(state, this.options)));
  }
}

const ROLE_KEYS = ['participant', 'volunteer', 'organizer', 'system_administrator'];

class MemoryInvitationsUnit implements InvitationsUnitOfWork {
  readonly audit: AuditStore;

  constructor(
    private readonly state: MemoryState,
    private readonly options: MemoryInvitationsOptions,
  ) {
    this.audit = new MemoryAuditStore(state);
  }

  async findEditionStatus(editionId: string): Promise<string | null> {
    return this.state.editions.find((row) => row.id === editionId)?.status ?? null;
  }

  async findStationEdition(stationId: string): Promise<string | null> {
    return this.state.stations.find((row) => row.id === stationId)?.editionId ?? null;
  }

  async findUserEmail(userId: string): Promise<string | null> {
    return this.options.userEmail?.(userId) ?? null;
  }

  async lockInvitationTarget(): Promise<void> {}

  async hasPendingInvitation(emailNormalized: string, roleKey: string, editionId: string): Promise<boolean> {
    const now = new Date();
    return this.state.invitations.some(
      (row) =>
        row.emailNormalized === emailNormalized &&
        row.roleKey === roleKey &&
        row.editionId === editionId &&
        !row.acceptedAt &&
        !row.revokedAt &&
        row.expiresAt > now,
    );
  }

  async insertInvitation(input: NewInvitation): Promise<{ id: string; expiresAt: Date } | null> {
    if (!ROLE_KEYS.includes(input.roleKey)) return null;
    const row: MemoryInvitation = {
      id: randomUUID(),
      emailNormalized: input.emailNormalized,
      roleKey: input.roleKey,
      editionId: input.editionId,
      stationId: input.stationId,
      digestHex: input.tokenDigest.toString('hex'),
      createdByUserId: input.createdByUserId,
      expiresAt: input.expiresAt,
      acceptedAt: null,
      revokedAt: null,
    };
    this.state.invitations.push(row);
    this.options.onInsert?.(structuredClone(row));
    return { id: row.id, expiresAt: row.expiresAt };
  }
}
