import type { AuditStore } from '../audit/audit.store.js';
import {
  MemoryAuditStore,
  MemoryDatabase,
  MemoryIdempotencyStore,
  type MemoryState,
} from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import { MemoryQrCredentialStore, type QrCredentialStore } from '../qr/qr-credential.store.js';
import {
  EligibilityRepository,
  type EligibilityRow,
  type EligibilityUnitOfWork,
  type RegistrationListFilter,
  type RegistrationListRow,
  type SangamIdAssignment,
} from './eligibility.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgEligibilityRepository. */
export class MemoryEligibilityRepository extends EligibilityRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: EligibilityUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryEligibilityUnit(state)));
  }
}

class MemoryEligibilityUnit implements EligibilityUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
    this.audit = new MemoryAuditStore(state);
    this.qrCredentials = new MemoryQrCredentialStore(state);
  }

  async editionExists(editionId: string): Promise<boolean> {
    return this.state.editions.some((row) => row.id === editionId);
  }

  async listRegistrations(filter: RegistrationListFilter): Promise<RegistrationListRow[]> {
    const rows: RegistrationListRow[] = [];
    for (const row of [...this.state.eligibility].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const registration = this.state.registrations.find((item) => item.id === row.registrationId);
      const participant = this.state.participants.find((item) => item.id === row.participantId);
      if (!registration || !participant || registration.editionId !== filter.editionId) continue;
      if (filter.eligibility && row.status !== filter.eligibility) continue;
      if (filter.registrationType && registration.registrationType !== filter.registrationType) continue;
      if (filter.afterId && row.id <= filter.afterId) continue;
      rows.push({
        eligibilityId: row.id,
        registrationId: registration.id,
        registrationReference: registration.reference,
        registrationType: registration.registrationType,
        participantId: participant.id,
        displayName: participant.displayName,
        sangamId: participant.sangamId,
        eligibility: row.status,
        hasActiveCredential: this.state.qrCredentials.some(
          (item) => item.participantId === participant.id && item.editionId === registration.editionId && item.revokedAt === null,
        ),
        submittedAt: registration.submittedAt,
        decidedAt: row.decidedAt,
      });
    }
    return rows.slice(0, filter.limit);
  }

  async lockEligibility(registrationId: string, participantId: string): Promise<EligibilityRow | null> {
    const row = this.state.eligibility.find(
      (item) => item.registrationId === registrationId && item.participantId === participantId,
    );
    const registration = this.state.registrations.find((item) => item.id === registrationId);
    const participant = this.state.participants.find((item) => item.id === participantId);
    const edition = this.state.editions.find((item) => item.id === registration?.editionId);
    if (!row || !registration || !participant || !edition) return null;
    return {
      id: row.id,
      registrationId,
      participantId,
      editionId: edition.id,
      status: row.status,
      sangamId: participant.sangamId,
      sangamIdAssignedAt: participant.sangamIdAssignedAt,
      editionTimeZone: edition.timeZone,
      editionStartsAt: edition.startsAt,
    };
  }

  async recordDecision(
    eligibilityId: string,
    input: { status: string; decidedByUserId: string; reasonCode: string | null },
  ): Promise<Date> {
    const row = this.state.eligibility.find((item) => item.id === eligibilityId);
    if (!row) throw new Error('Eligibility update did not return a row.');
    const decidedAt = new Date();
    Object.assign(row, { status: input.status, decidedByUserId: input.decidedByUserId, reasonCode: input.reasonCode, decidedAt });
    return decidedAt;
  }

  async nextSangamIdNumber(year: number): Promise<number> {
    const next = (this.state.sangamIdCounters[year] ?? 0) + 1;
    this.state.sangamIdCounters[year] = next;
    return next;
  }

  async assignSangamId(participantId: string, sangamId: string): Promise<SangamIdAssignment> {
    if (this.state.participants.some((item) => item.sangamId === sangamId)) {
      throw Object.assign(new Error('duplicate key value violates participants_sangam_id_uq'), { code: '23505' });
    }
    const participant = this.state.participants.find((item) => item.id === participantId);
    if (!participant || participant.sangamId) throw new Error('Participant already has a Sangam ID.');
    const assignedAt = new Date();
    participant.sangamId = sangamId;
    participant.sangamIdAssignedAt = assignedAt;
    return { sangamId, assignedAt };
  }
}
