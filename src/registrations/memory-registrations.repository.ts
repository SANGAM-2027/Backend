import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import {
  MemoryAuditStore,
  MemoryDatabase,
  MemoryIdempotencyStore,
  type MemoryState,
} from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import {
  RegistrationsRepository,
  type ActiveEditionRow,
  type EditionEventRow,
  type KeyedId,
  type NewAccessibilityRecord,
  type NewParticipant,
  type NewRegistration,
  type NewTeamMember,
  type RegistrationsUnitOfWork,
} from './registrations.repository.js';

/** In-memory persistence for unit and HTTP tests. Lookup ids equal their keys. */
export class MemoryRegistrationsRepository extends RegistrationsRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: RegistrationsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryRegistrationsUnit(state)));
  }
}

class MemoryRegistrationsUnit implements RegistrationsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
    this.audit = new MemoryAuditStore(state);
  }

  async listActiveEditions(): Promise<ActiveEditionRow[]> {
    return this.state.editions
      .filter((row) => row.status === 'active')
      .map((row) => ({
        id: row.id,
        registrationOpensAt: row.registrationOpensAt,
        registrationClosesAt: row.registrationClosesAt,
      }));
  }

  async findRegistrationTypeAccess(editionId: string, registrationType: string): Promise<boolean | null> {
    return (
      this.state.registrationTypeAccess.find(
        (row) => row.editionId === editionId && row.registrationType === registrationType,
      )?.isOpen ?? null
    );
  }

  async findEventsByKeys(editionId: string, keys: readonly string[]): Promise<EditionEventRow[]> {
    return this.state.events
      .filter((row) => row.editionId === editionId && keys.includes(row.key))
      .map((row) => ({
        id: row.id,
        key: row.key,
        status: row.status,
        registrationOpensAt: row.registrationOpensAt,
        registrationClosesAt: row.registrationClosesAt,
      }));
  }

  async findNeedTypes(keys: readonly string[]): Promise<KeyedId[]> {
    return this.state.needTypes.filter((key) => keys.includes(key)).map((key) => ({ key, id: key }));
  }

  async findFoodPreferenceType(key: string): Promise<string | null> {
    return this.state.foodPreferenceTypes.includes(key) ? key : null;
  }

  async findCurrentConsentTypes(keys: readonly string[]): Promise<KeyedId[]> {
    return this.state.consentKeys.filter((key) => keys.includes(key)).map((key) => ({ key, id: key }));
  }

  async insertParticipant(input: NewParticipant): Promise<string> {
    const id = randomUUID();
    this.state.participants.push({
      id,
      sangamId: null,
      sangamIdAssignedAt: null,
      status: 'active',
      displayName: input.displayName,
      email: input.email,
    });
    return id;
  }

  async insertRegistration(input: NewRegistration): Promise<string | null> {
    if (this.state.registrations.some((row) => row.reference === input.reference)) return null;
    const id = randomUUID();
    this.state.registrations.push({
      id,
      reference: input.reference,
      editionId: input.editionId,
      participantId: input.participantId,
      registrationType: input.registrationType,
      status: 'submitted',
      applicantEmail: input.email,
      submittedAt: new Date(),
      teamName: input.teamName ?? null,
      accompanyingName: input.accompanyingName ?? null,
    });
    return id;
  }

  async insertPendingEligibility(registrationId: string, participantId: string, teamMemberId: string | null = null): Promise<void> {
    this.state.eligibility.push({
      id: randomUUID(),
      registrationId,
      participantId,
      teamMemberId,
      status: 'pending',
      decidedByUserId: null,
      decidedAt: null,
      reasonCode: null,
    });
  }

  async insertTeam(input: { registrationId: string; name: string; captainParticipantId: string }): Promise<string> {
    const id = randomUUID();
    this.state.teams.push({ id, ...input });
    return id;
  }

  async insertTeamMember(input: NewTeamMember): Promise<string> {
    const id = randomUUID();
    this.state.teamMembers.push({ id, ...input });
    return id;
  }

  async insertSubmittedHistory(registrationId: string): Promise<void> {
    this.state.approvalHistory.push({ registrationId, toStatus: 'submitted' });
  }

  async insertEmergencyContact(registrationId: string): Promise<void> {
    this.state.emergencyContacts.push({ registrationId });
  }

  async insertFoodPreference(registrationId: string, preferenceTypeId: string): Promise<void> {
    this.state.foodPreferences.push({ registrationId, preferenceKey: preferenceTypeId });
  }

  async insertConsents(
    registrationId: string,
    _participantId: string,
    choices: readonly { consentTypeId: string; choice: string }[],
  ): Promise<void> {
    for (const choice of choices) {
      this.state.consents.push({ registrationId, consentKey: choice.consentTypeId, choice: choice.choice });
    }
  }

  async insertAccessibilityRecord(input: NewAccessibilityRecord): Promise<string> {
    const id = randomUUID();
    this.state.accessibilityRecords.push({ id, registrationId: input.registrationId, category: input.category, needKeys: [] });
    return id;
  }

  async insertNeedSelections(accessibilityRecordId: string, needTypeIds: readonly string[]): Promise<void> {
    const record = this.state.accessibilityRecords.find((row) => row.id === accessibilityRecordId);
    if (record) record.needKeys.push(...needTypeIds);
  }

  async insertEventSelections(registrationId: string, participantId: string, eventIds: readonly string[]): Promise<void> {
    for (const eventId of eventIds) this.state.eventRegistrations.push({ registrationId, eventId, participantId });
  }

  async findDuplicateCandidate(input: {
    editionId: string;
    email: string;
    registrationType: string;
    excludeRegistrationId: string;
  }): Promise<string | null> {
    const match = this.state.registrations.find(
      (row) =>
        row.editionId === input.editionId &&
        row.registrationType === input.registrationType &&
        row.applicantEmail === input.email &&
        row.id !== input.excludeRegistrationId,
    );
    return match?.participantId ?? null;
  }

  async insertDuplicateReview(input: {
    registrationId: string;
    candidateParticipantId: string;
    reasonCode: string;
  }): Promise<void> {
    this.state.duplicateReviews.push({
      registrationId: input.registrationId,
      candidateParticipantId: input.candidateParticipantId,
      reason: input.reasonCode,
    });
  }
}
