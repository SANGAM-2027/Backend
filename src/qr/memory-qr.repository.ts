import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, MemoryIdempotencyStore, type MemoryState } from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import { MemoryQrCredentialStore, type QrCredentialStore } from './qr-credential.store.js';
import { QrRepository, type DisplayCredentialRow, type ParticipantPassRow, type QrUnitOfWork, type SangamIdRow } from './qr.repository.js';


/** In-memory persistence for unit and HTTP tests. Production uses PgQrRepository. */
export class MemoryQrRepository extends QrRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: QrUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryQrUnit(state)));
  }
}

export function isEligibleInEdition(state: MemoryState, participantId: string, editionId: string): boolean {
  return state.eligibility.some(
    (row) =>
      row.participantId === participantId &&
      row.status === 'eligible' &&
      state.registrations.some((registration) => registration.id === row.registrationId && registration.editionId === editionId),
  );
}

class MemoryQrUnit implements QrUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
    this.audit = new MemoryAuditStore(state);
    this.qrCredentials = new MemoryQrCredentialStore(state);
  }

  async linkedParticipantIds(userId: string): Promise<string[]> {
    return this.state.accountLinks.filter((row) => row.userId === userId).map((row) => row.participantId);
  }

  async findSangamId(participantId: string): Promise<SangamIdRow | null> {
    const row = this.state.participants.find((participant) => participant.id === participantId);
    return row ? { sangamId: row.sangamId, assignedAt: row.sangamIdAssignedAt } : null;
  }
  async findParticipantPass(participantId: string, editionId: string): Promise<ParticipantPassRow> {
    const participant = this.state.participants.find((item) => item.id === participantId);
    const registration = this.state.registrations.find(
      (item) => item.participantId === participantId && item.editionId === editionId,
    );
    const stateAny = this.state as unknown as {
      eventRegistrations?: { participantId: string; participantRegistrationId: string; eventId: string; status: string }[];
      events?: { id: string; displayName: string }[];
    };
    const enrolledIds = new Set(
      (stateAny.eventRegistrations ?? [])
        .filter(
          (row) =>
            row.participantId === participantId &&
            (!registration || row.participantRegistrationId === registration.id) &&
            row.status !== 'cancelled' &&
            row.status !== 'withdrawn',
        )
        .map((row) => row.eventId),
    );
    const events = (stateAny.events ?? [])
      .filter((ev) => enrolledIds.has(ev.id))
      .map((ev) => ev.displayName);

    return {
      displayName: participant?.displayName ?? 'Participant',
      sangamId: participant?.sangamId ?? null,
      registrationReference: (registration as { registrationReference?: string } | undefined)?.registrationReference ?? null,

      events,
    };
  }


  async listActiveCredentials(participantId: string): Promise<DisplayCredentialRow[]> {
    return this.state.qrCredentials
      .filter((row) => row.participantId === participantId && row.revokedAt === null)
      .map((row) => ({
        id: row.id,
        editionId: row.editionId,
        wrappedKey: Buffer.from(row.wrappedKeyHex, 'hex'),
        issuedAt: row.issuedAt,
        eligible: isEligibleInEdition(this.state, participantId, row.editionId),
      }));
  }

  async editionExists(editionId: string): Promise<boolean> {
    return this.state.editions.some((row) => row.id === editionId);
  }

  async lockEligibleWithoutCredential(editionId: string): Promise<string[]> {
    return this.state.participants
      .filter(
        (participant) =>
          isEligibleInEdition(this.state, participant.id, editionId) &&
          !this.state.qrCredentials.some(
            (row) => row.participantId === participant.id && row.editionId === editionId && row.revokedAt === null,
          ),
      )
      .map((participant) => participant.id)
      .sort();
  }
}
