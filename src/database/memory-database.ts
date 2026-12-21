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
  teamName?: string | null;
  accompanyingName?: string | null;
}

export interface MemoryEligibility {
  id: string;
  registrationId: string;
  participantId: string;
  teamMemberId?: string | null;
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

export interface MemoryQrCredential {
  id: string;
  participantId: string;
  editionId: string;
  wrappedKeyHex: string;
  issuedAt: Date;
  revokedAt: Date | null;
}

export interface MemoryMealService {
  id: string;
  editionId: string;
  serviceKey: string;
  mealPeriod: string;
  serviceDate: string;
  startsAt: Date | null;
  endsAt: Date | null;
  locationName: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryStation {
  id: string;
  editionId: string;
  mealServiceId: string | null;
  stationCode: string;
  displayName: string;
  status: string;
  createdAt: Date;
}

export interface MemoryVolunteerAssignment {
  id: string;
  volunteerId: string;
  editionId: string;
  assignmentType: string;
  mealServiceId: string | null;
  stationId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  assignedByUserId: string | null;
  assignedAt: Date;
  revokedAt: Date | null;
}

export interface MemoryEntitlement {
  id: string;
  mealServiceId: string;
  participantId: string;
  registrationId: string | null;
  status: string;
  issuedAt: Date;
  issuedByUserId: string | null;
}

export interface MemoryRedemption {
  id: string;
  entitlementId: string;
  scanAttemptId: string;
  redeemedByUserId: string;
  volunteerAssignmentId: string;
  stationId: string;
  redeemedAt: Date;
}

export interface MemoryVenue {
  id: string;
  editionId: string;
  parentVenueId: string | null;
  venueKey: string;
  displayName: string;
  kind: string;
  status: string;
  notes: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemorySchedule {
  id: string;
  editionId: string;
  eventId: string;
  venueId: string | null;
  scheduleKey: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  notes: string | null;
  version: number;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryFixture {
  id: string;
  editionId: string;
  eventId: string;
  scheduleId: string | null;
  venueId: string | null;
  fixtureKey: string;
  roundLabel: string;
  matchNumber: number;
  sideAName: string;
  sideBName: string;
  sideAInstitutionKey: string;
  sideAInstitutionName: string;
  sideBInstitutionKey: string;
  sideBInstitutionName: string;
  startsAt: Date | null;
  status: string;
  version: number;
  scoreA: number | null;
  scoreB: number | null;
  outcome: string | null;
  finalizedAt: Date | null;
  recordedByUserId: string | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryStanding {
  editionId: string;
  eventId: string;
  institutionKey: string;
  institutionName: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  scoreFor: number;
  scoreAgainst: number;
}

export interface MemoryScanAttempt {
  id: string;
  clientEventId: string;
  volunteerAssignmentId: string | null;
  scannerUserId: string;
  credentialId: string | null;
  participantId: string | null;
  entryChannel: string;
  purpose: string;
  result: string;
  presentedTokenDigestHex: string | null;
  manualReferenceDigestHex: string | null;
  receivedAt: Date;
}

export interface MemoryAnnouncement {
  id: string;
  message: string;
  isActive: boolean;
  expiresAt: Date | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryRegistrationTypeAccess {
  editionId: string;
  registrationType: string;
  isOpen: boolean;
  updatedByUserId: string | null;
  updatedAt: Date;
}

export interface MemoryState {
  sports: string[];
  needTypes: string[];
  foodPreferenceTypes: string[];
  consentKeys: string[];
  stations: MemoryStation[];
  editions: MemoryEdition[];
  events: MemoryEvent[];
  participants: MemoryParticipant[];
  registrations: MemoryRegistration[];
  eligibility: MemoryEligibility[];
  teams: { id: string; registrationId: string; name: string; captainParticipantId: string }[];
  teamMembers: { id: string; teamId: string; participantId: string; name: string; age: number | null; sortOrder: number }[];
  registrationTypeAccess: MemoryRegistrationTypeAccess[];
  approvalHistory: { registrationId: string; toStatus: string }[];
  emergencyContacts: { registrationId: string }[];
  foodPreferences: { registrationId: string; preferenceKey: string }[];
  consents: { registrationId: string; consentKey: string; choice: string }[];
  accessibilityRecords: { id: string; registrationId: string; category: string | null; needKeys: string[] }[];
  eventRegistrations: { registrationId: string; eventId: string; participantId: string }[];
  duplicateReviews: { registrationId: string; candidateParticipantId: string; reason: string }[];
  foodEntitlements: MemoryEntitlement[];
  foodRedemptions: MemoryRedemption[];
  qrCredentials: MemoryQrCredential[];
  accountLinks: { userId: string; participantId: string }[];
  roleAssignments: { userId: string; roleKey: string; editionId: string | null }[];
  mealServices: MemoryMealService[];
  volunteerProfiles: { id: string; userId: string; displayName: string; status: string }[];
  volunteerAssignments: MemoryVolunteerAssignment[];
  scanAttempts: MemoryScanAttempt[];
  venues: MemoryVenue[];
  schedules: MemorySchedule[];
  fixtures: MemoryFixture[];
  standings: MemoryStanding[];
  sangamIdCounters: Record<number, number>;
  invitations: MemoryInvitation[];
  announcements: MemoryAnnouncement[];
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
    teams: [],
    teamMembers: [],
    registrationTypeAccess: [],
    approvalHistory: [],
    emergencyContacts: [],
    foodPreferences: [],
    consents: [],
    accessibilityRecords: [],
    eventRegistrations: [],
    duplicateReviews: [],
    foodEntitlements: [],
    foodRedemptions: [],
    qrCredentials: [],
    accountLinks: [],
    roleAssignments: [],
    mealServices: [],
    volunteerProfiles: [],
    volunteerAssignments: [],
    scanAttempts: [],
    venues: [],
    schedules: [],
    fixtures: [],
    standings: [],
    sangamIdCounters: {},
    invitations: [],
    announcements: [],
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

  seedStation(editionId: string, mealServiceId: string | null = null): string {
    const id = randomUUID();
    this.state.stations.push({
      id,
      editionId,
      mealServiceId,
      stationCode: `S-${id.slice(0, 6)}`,
      displayName: 'Counter',
      status: 'active',
      createdAt: new Date(),
    });
    return id;
  }

  /** Stands in for the participant_account_links row that Google sign-in writes. */
  seedAccountLink(userId: string, participantId: string): void {
    this.state.accountLinks.push({ userId, participantId });
  }

  seedEdition(startsAt: Date | null = new Date('2026-12-20T03:30:00Z')): string {
    const id = randomUUID();
    const now = new Date();
    this.state.editions.push({
      id,
      editionKey: `e-${id.slice(0, 6)}`,
      displayName: 'Sangam',
      status: 'active',
      timeZone: 'Asia/Kolkata',
      registrationOpensAt: null,
      registrationClosesAt: null,
      startsAt,
      endsAt: null,
      version: 2,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  /** One registration with one person and an eligibility row in the given state. */
  seedRegistration(
    editionId: string,
    options: { eligibility?: string; registrationType?: string; sangamId?: string | null; displayName?: string } = {},
  ): { registrationId: string; participantId: string; reference: string } {
    const participantId = randomUUID();
    const registrationId = randomUUID();
    const reference = `SANGAM-${registrationId.slice(0, 8).toUpperCase()}`;
    const sangamId = options.sangamId ?? null;
    this.state.participants.push({
      id: participantId,
      sangamId,
      sangamIdAssignedAt: sangamId ? new Date() : null,
      status: 'active',
      displayName: options.displayName ?? 'Athlete',
      email: null,
    });
    this.state.registrations.push({
      id: registrationId,
      reference,
      editionId,
      participantId,
      registrationType: options.registrationType ?? 'individual',
      status: 'submitted',
      applicantEmail: 'athlete@example.org',
      submittedAt: new Date(),
    });
    const eligible = options.eligibility === 'eligible';
    this.state.eligibility.push({
      id: randomUUID(),
      registrationId,
      participantId,
      status: options.eligibility ?? 'pending',
      decidedByUserId: eligible ? 'admin' : null,
      decidedAt: eligible ? new Date() : null,
      reasonCode: null,
    });
    return { registrationId, participantId, reference };
  }

  seedMealService(editionId: string, status = 'open'): { mealServiceId: string; stationId: string } {
    const mealServiceId = randomUUID();
    const now = new Date();
    this.state.mealServices.push({
      id: mealServiceId,
      editionId,
      serviceKey: `lunch-${mealServiceId.slice(0, 6)}`,
      mealPeriod: 'lunch',
      serviceDate: '2026-12-20',
      startsAt: null,
      endsAt: null,
      locationName: 'Hall A',
      status,
      createdAt: now,
      updatedAt: now,
    });
    return { mealServiceId, stationId: this.seedStation(editionId, mealServiceId) };
  }

  /** A volunteer profile whose user holds the volunteer role in the edition. */
  seedVolunteer(userId: string, editionId: string): string {
    const id = randomUUID();
    this.state.volunteerProfiles.push({ id, userId, displayName: `${userId}@example.org`, status: 'active' });
    this.state.roleAssignments.push({ userId, roleKey: 'volunteer', editionId });
    return id;
  }

  seedAssignment(
    volunteerId: string,
    editionId: string,
    scope: { mealServiceId: string; stationId: string } | null = null,
  ): string {
    const id = randomUUID();
    this.state.volunteerAssignments.push({
      id,
      volunteerId,
      editionId,
      assignmentType: scope ? 'food_distribution' : 'identity_verify',
      mealServiceId: scope?.mealServiceId ?? null,
      stationId: scope?.stationId ?? null,
      startsAt: null,
      endsAt: null,
      assignedByUserId: null,
      assignedAt: new Date(),
      revokedAt: null,
    });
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
