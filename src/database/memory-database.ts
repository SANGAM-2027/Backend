import { randomUUID } from 'node:crypto';
import type { AuditEntry, AuditStore } from '../audit/audit.store.js';
import type { IdempotencyScope, IdempotencyStore, SaveResponseInput, StoredResponse } from '../idempotency/idempotency.store.js';

export interface MemoryEdition {
  id: string;
  editionKey: string;
  displayName: string;
  status: string;
  timeZone: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
  startsAt: Date | null;
  endsAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryEvent {
  id: string;
  editionId: string;
  sportKey: string;
  key: string;
  displayName: string;
  status: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
  updatedAt: Date;
}

export interface MemoryParticipant {
  id: string;
  sangamId: string | null;
  sangamIdAssignedAt: Date | null;
  status: string;
  displayName: string;
  email: string | null;
}

export interface MemoryRegistration {
  id: string;
  reference: string;
  editionId: string;
  participantId: string;
  registrationType: string;
  status: string;
  applicantEmail: string;
  submittedAt: Date;
}

export interface MemoryEligibility {
  id: string;
  registrationId: string;
  participantId: string;
  status: string;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  reasonCode: string | null;
}

export interface MemoryInvitation {
  id: string;
  emailNormalized: string;
  roleKey: string;
  editionId: string;
  stationId: string | null;
  digestHex: string;
  createdByUserId: string;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

export interface MemoryState {
  sports: string[];
  needTypes: string[];
  foodPreferenceTypes: string[];
  consentKeys: string[];
  stations: { id: string; editionId: string }[];
  editions: MemoryEdition[];
  events: MemoryEvent[];
  participants: MemoryParticipant[];
  registrations: MemoryRegistration[];
  eligibility: MemoryEligibility[];
  approvalHistory: { registrationId: string; toStatus: string }[];
  emergencyContacts: { registrationId: string }[];
  foodPreferences: { registrationId: string; preferenceKey: string }[];
  consents: { registrationId: string; consentKey: string; choice: string }[];
  accessibilityRecords: { id: string; registrationId: string; category: string | null; needKeys: string[] }[];
  eventRegistrations: { registrationId: string; eventId: string; participantId: string }[];
  duplicateReviews: { registrationId: string; candidateParticipantId: string; reason: string }[];
  foodEntitlements: { participantId: string }[];
  sangamIdCounters: Record<number, number>;
  invitations: MemoryInvitation[];
  idempotency: { scope: string; actorUserId: string | null; key: string; fingerprintHex: string; status: number; body: unknown }[];
  audits: AuditEntry[];
}

function seededState(): MemoryState {
  return {
    sports: ['athletics', 'cricket', 'badminton', 'table-tennis', 'chess', 'basketball'],
    needTypes: [
      'wheelchair-access',
      'sign-language-interpreter',
      'screen-reader-material',
      'accessible-accommodation',
      'escort-required',
      'dietary-needs',
    ],
    foodPreferenceTypes: ['veg', 'non-veg', 'jain', 'other'],
    consentKeys: ['accuracy', 'medical_fitness', 'data_processing', 'media'],
    stations: [],
    editions: [],
    events: [],
    participants: [],
    registrations: [],
    eligibility: [],
    approvalHistory: [],
    emergencyContacts: [],
    foodPreferences: [],
    consents: [],
    accessibilityRecords: [],
    eventRegistrations: [],
    duplicateReviews: [],
    foodEntitlements: [],
    sangamIdCounters: {},
    invitations: [],
    idempotency: [],
    audits: [],
  };
}

/**
 * Shared in-memory tables for unit and HTTP tests, seeded like migration 0002.
 * Transactions run one at a time and roll back on error. Production uses PostgreSQL.
 */
export class MemoryDatabase {
  state: MemoryState = seededState();
  private queue: Promise<unknown> = Promise.resolve();

  transaction<T>(work: (state: MemoryState) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const snapshot = structuredClone(this.state);
      try {
        return await work(this.state);
      } catch (error) {
        this.state = snapshot;
        throw error;
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  seedStation(editionId: string): string {
    const id = randomUUID();
    this.state.stations.push({ id, editionId });
    return id;
  }

  auditActions(): string[] {
    return this.state.audits.map((entry) => entry.action);
  }
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  constructor(private readonly state: MemoryState) {}

  async lock(): Promise<void> {}

  async find(scope: IdempotencyScope): Promise<StoredResponse | null> {
    const row = this.state.idempotency.find(
      (item) => item.scope === scope.scope && item.actorUserId === scope.actorUserId && item.key === scope.key,
    );
    if (!row) return null;
    return { fingerprint: Buffer.from(row.fingerprintHex, 'hex'), status: row.status, body: structuredClone(row.body) };
  }

  async save(input: SaveResponseInput): Promise<void> {
    this.state.idempotency.push({
      scope: input.scope,
      actorUserId: input.actorUserId,
      key: input.key,
      fingerprintHex: input.fingerprint.toString('hex'),
      status: input.status,
      body: structuredClone(input.body),
    });
  }
}

export class MemoryAuditStore implements AuditStore {
  constructor(private readonly state: MemoryState) {}

  async insert(entry: AuditEntry): Promise<string> {
    this.state.audits.push(structuredClone(entry));
    return randomUUID();
  }
}
