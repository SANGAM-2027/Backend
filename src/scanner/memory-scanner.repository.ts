import { randomUUID } from 'node:crypto';
import { MemoryDatabase, MemoryIdempotencyStore, type MemoryState } from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import { isEligibleInEdition } from '../qr/memory-qr.repository.js';
import {
  ScannerRepository,
  type NewRedemption,
  type NewScanAttempt,
  type PriorRedemption,
  type ScanCredential,
  type ScanMealService,
  type ScanParticipant,
  type ScannerAssignment,
  type ScannerUnitOfWork,
} from './scanner.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgScannerRepository. */
export class MemoryScannerRepository extends ScannerRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: ScannerUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryScannerUnit(state)));
  }
}

class MemoryScannerUnit implements ScannerUnitOfWork {
  readonly idempotency: IdempotencyStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
  }

  async findVolunteerProfileId(userId: string): Promise<string | null> {
    return this.state.volunteerProfiles.find((row) => row.userId === userId && row.status === 'active')?.id ?? null;
  }

  async listActiveAssignments(
    volunteerId: string,
    assignmentType: 'identity_verify' | 'food_distribution',
  ): Promise<ScannerAssignment[]> {
    const now = new Date();
    return this.state.volunteerAssignments
      .filter(
        (row) =>
          row.volunteerId === volunteerId &&
          row.assignmentType === assignmentType &&
          row.revokedAt === null &&
          (row.startsAt === null || row.startsAt <= now) &&
          (row.endsAt === null || row.endsAt > now),
      )
      .map((row) => ({ id: row.id, editionId: row.editionId, mealServiceId: row.mealServiceId, stationId: row.stationId }));
  }

  async findCredential(credentialId: string): Promise<ScanCredential | null> {
    const row = this.state.qrCredentials.find((item) => item.id === credentialId);
    return row
      ? {
          id: row.id,
          participantId: row.participantId,
          editionId: row.editionId,
          wrappedKey: Buffer.from(row.wrappedKeyHex, 'hex'),
          revoked: row.revokedAt !== null,
        }
      : null;
  }

  async resolveManualReference(reference: string, editionId: string): Promise<string | null> {
    const matches = new Set<string>();
    for (const participant of this.state.participants) {
      if (participant.sangamId !== reference) continue;
      const inEdition = this.state.eligibility.some(
        (row) =>
          row.participantId === participant.id &&
          this.state.registrations.some((registration) => registration.id === row.registrationId && registration.editionId === editionId),
      );
      if (inEdition) matches.add(participant.id);
    }
    for (const registration of this.state.registrations) {
      if (registration.reference === reference && registration.editionId === editionId) matches.add(registration.participantId);
    }
    return matches.size === 1 ? [...matches][0]! : null;
  }

  async isEligible(participantId: string, editionId: string): Promise<boolean> {
    return isEligibleInEdition(this.state, participantId, editionId);
  }

  async findParticipant(participantId: string): Promise<ScanParticipant | null> {
    const row = this.state.participants.find((item) => item.id === participantId);
    return row ? { displayName: row.displayName, sangamId: row.sangamId } : null;
  }

  async lockMealService(mealServiceId: string): Promise<ScanMealService | null> {
    const row = this.state.mealServices.find((item) => item.id === mealServiceId);
    return row ? { id: row.id, editionId: row.editionId, mealPeriod: row.mealPeriod, status: row.status } : null;
  }

  async lockActiveEntitlement(mealServiceId: string, participantId: string): Promise<string | null> {
    return (
      this.state.foodEntitlements.find(
        (row) => row.mealServiceId === mealServiceId && row.participantId === participantId && row.status === 'active',
      )?.id ?? null
    );
  }

  async findRedemption(entitlementId: string): Promise<PriorRedemption | null> {
    const row = this.state.foodRedemptions.find((item) => item.entitlementId === entitlementId);
    if (!row) return null;
    const station = this.state.stations.find((item) => item.id === row.stationId);
    return { id: row.id, redeemedAt: row.redeemedAt, redeemedByUserId: row.redeemedByUserId, stationName: station?.displayName ?? '' };
  }

  async insertScanAttempt(input: NewScanAttempt): Promise<{ id: string; receivedAt: Date }> {
    if (this.state.scanAttempts.some((row) => row.scannerUserId === input.scannerUserId && row.clientEventId === input.clientEventId)) {
      throw Object.assign(new Error('duplicate scan attempt'), { code: '23505' });
    }
    const row = {
      id: randomUUID(),
      clientEventId: input.clientEventId,
      volunteerAssignmentId: input.volunteerAssignmentId,
      scannerUserId: input.scannerUserId,
      credentialId: input.credentialId,
      participantId: input.participantId,
      entryChannel: input.entryChannel,
      purpose: input.purpose,
      result: input.result,
      presentedTokenDigestHex: input.presentedTokenDigest?.toString('hex') ?? null,
      manualReferenceDigestHex: input.manualReferenceDigest?.toString('hex') ?? null,
      receivedAt: new Date(),
    };
    this.state.scanAttempts.push(row);
    return { id: row.id, receivedAt: row.receivedAt };
  }

  async insertRedemption(input: NewRedemption): Promise<{ id: string; redeemedAt: Date }> {
    if (this.state.foodRedemptions.some((row) => row.entitlementId === input.entitlementId)) {
      throw Object.assign(new Error('duplicate redemption'), { code: '23505' });
    }
    const row = {
      id: randomUUID(),
      entitlementId: input.entitlementId,
      scanAttemptId: input.scanAttemptId,
      redeemedByUserId: input.redeemedByUserId,
      volunteerAssignmentId: input.volunteerAssignmentId,
      stationId: input.stationId,
      redeemedAt: new Date(),
    };
    this.state.foodRedemptions.push(row);
    return { id: row.id, redeemedAt: row.redeemedAt };
  }
}
