import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';

export interface ScannerAssignment {
  id: string;
  editionId: string;
  mealServiceId: string | null;
  stationId: string | null;
}

export interface ScanCredential {
  id: string;
  participantId: string;
  editionId: string;
  wrappedKey: Buffer;
  revoked: boolean;
}

export interface ScanParticipant {
  displayName: string;
  sangamId: string | null;
}

export interface ScanMealService {
  id: string;
  editionId: string;
  mealPeriod: string;
  status: string;
}

export interface PriorRedemption {
  id: string;
  redeemedAt: Date;
  redeemedByUserId: string;
  stationName: string;
}

export interface NewScanAttempt {
  clientEventId: string;
  volunteerAssignmentId: string | null;
  scannerUserId: string;
  credentialId: string | null;
  participantId: string | null;
  entryChannel: 'qr' | 'manual';
  purpose: 'identity_verify' | 'food_redemption';
  result: string;
  /** SHA-256 of the presented code or typed reference; the raw value is never stored. */
  presentedTokenDigest: Buffer | null;
  manualReferenceDigest: Buffer | null;
  clientScannedAt: Date;
  requestFingerprint: Buffer;
  failureCode: string | null;
}

export interface NewRedemption {
  entitlementId: string;
  scanAttemptId: string;
  redeemedByUserId: string;
  volunteerAssignmentId: string;
  stationId: string;
  idempotencyKey: string;
}

export interface ScannerUnitOfWork {
  readonly idempotency: IdempotencyStore;
  findVolunteerProfileId(userId: string): Promise<string | null>;
  /** Assignments of one type that are not revoked and whose time window includes now. */
  listActiveAssignments(volunteerId: string, assignmentType: 'identity_verify' | 'food_distribution'): Promise<ScannerAssignment[]>;
  findCredential(credentialId: string): Promise<ScanCredential | null>;
  /**
   * Resolves a Sangam ID, or a registration reference to that registration's applicant, within the
   * edition. Team members are found by their own Sangam ID.
   */
  resolveManualReference(reference: string, editionId: string): Promise<string | null>;
  isEligible(participantId: string, editionId: string): Promise<boolean>;
  findParticipant(participantId: string): Promise<ScanParticipant | null>;
  lockMealService(mealServiceId: string): Promise<ScanMealService | null>;
  /** Locks the participant's active entitlement so concurrent scans redeem it at most once. */
  lockActiveEntitlement(mealServiceId: string, participantId: string): Promise<string | null>;
  findRedemption(entitlementId: string): Promise<PriorRedemption | null>;
  insertScanAttempt(input: NewScanAttempt): Promise<{ id: string; receivedAt: Date }>;
  insertRedemption(input: NewRedemption): Promise<{ id: string; redeemedAt: Date }>;
}

@Injectable()
export abstract class ScannerRepository {
  abstract transaction<T>(work: (unit: ScannerUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgScannerRepository extends ScannerRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: ScannerUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgScannerUnitOfWork(query)));
  }
}

export class PgScannerUnitOfWork implements ScannerUnitOfWork {
  readonly idempotency: IdempotencyStore;

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
  }

  async findVolunteerProfileId(userId: string): Promise<string | null> {
    const result = await this.query<IdSql>(
      `SELECT id FROM volunteer_profiles WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
    return result.rows[0]?.id ?? null;
  }

  async listActiveAssignments(
    volunteerId: string,
    assignmentType: 'identity_verify' | 'food_distribution',
  ): Promise<ScannerAssignment[]> {
    const result = await this.query<AssignmentSql>(
      `SELECT id, edition_id, meal_service_id, station_id
       FROM volunteer_assignments
       WHERE volunteer_id = $1
         AND assignment_type = $2
         AND revoked_at IS NULL
         AND (starts_at IS NULL OR starts_at <= now())
         AND (ends_at IS NULL OR ends_at > now())
       ORDER BY assigned_at, id`,
      [volunteerId, assignmentType],
    );
    return result.rows.map((row) => ({
      id: row.id,
      editionId: row.edition_id,
      mealServiceId: row.meal_service_id,
      stationId: row.station_id,
    }));
  }

  async findCredential(credentialId: string): Promise<ScanCredential | null> {
    const result = await this.query<CredentialSql>(
      `SELECT id, participant_id, edition_id, signing_key_wrapped, revoked_at IS NOT NULL AS revoked
       FROM participant_qr_credentials
       WHERE id = $1`,
      [credentialId],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          participantId: row.participant_id,
          editionId: row.edition_id,
          wrappedKey: row.signing_key_wrapped,
          revoked: row.revoked,
        }
      : null;
  }

  async resolveManualReference(reference: string, editionId: string): Promise<string | null> {
    const result = await this.query<ParticipantIdSql>(
      `SELECT p.id AS participant_id
       FROM participants p
       WHERE p.sangam_id = $1
         AND EXISTS (
           SELECT 1
           FROM registration_participant_eligibility e
           JOIN participant_registrations r ON r.id = e.registration_id
           WHERE e.participant_id = p.id AND r.edition_id = $2
         )
       UNION
       SELECT r.participant_id
       FROM participant_registrations r
       WHERE r.registration_reference = $1 AND r.edition_id = $2
       LIMIT 2`,
      [reference, editionId],
    );
    // A reference that matched more than one person is treated as not found.
    return result.rows.length === 1 ? result.rows[0]!.participant_id : null;
  }

  async isEligible(participantId: string, editionId: string): Promise<boolean> {
    const result = await this.query(
      `SELECT 1
       FROM registration_participant_eligibility e
       JOIN participant_registrations r ON r.id = e.registration_id
       WHERE e.participant_id = $1 AND r.edition_id = $2 AND e.status = 'eligible'
       LIMIT 1`,
      [participantId, editionId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async findParticipant(participantId: string): Promise<ScanParticipant | null> {
    const result = await this.query<ParticipantSql>(
      'SELECT display_name, sangam_id FROM participants WHERE id = $1',
      [participantId],
    );
    const row = result.rows[0];
    return row ? { displayName: row.display_name, sangamId: row.sangam_id } : null;
  }

  async lockMealService(mealServiceId: string): Promise<ScanMealService | null> {
    const result = await this.query<MealServiceSql>(
      'SELECT id, edition_id, meal_period, status FROM meal_services WHERE id = $1 FOR SHARE',
      [mealServiceId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, editionId: row.edition_id, mealPeriod: row.meal_period, status: row.status } : null;
  }

  async lockActiveEntitlement(mealServiceId: string, participantId: string): Promise<string | null> {
    const result = await this.query<IdSql>(
      `SELECT id
       FROM food_entitlements
       WHERE meal_service_id = $1 AND participant_id = $2 AND status = 'active'
       FOR UPDATE`,
      [mealServiceId, participantId],
    );
    return result.rows[0]?.id ?? null;
  }

  async findRedemption(entitlementId: string): Promise<PriorRedemption | null> {
    const result = await this.query<RedemptionSql>(
      `SELECT fr.id, fr.redeemed_at, fr.redeemed_by_user_id, s.display_name AS station_name
       FROM food_redemptions fr
       JOIN service_stations s ON s.id = fr.station_id
       WHERE fr.entitlement_id = $1`,
      [entitlementId],
    );
    const row = result.rows[0];
    return row
      ? { id: row.id, redeemedAt: row.redeemed_at, redeemedByUserId: row.redeemed_by_user_id, stationName: row.station_name }
      : null;
  }

  async insertScanAttempt(input: NewScanAttempt): Promise<{ id: string; receivedAt: Date }> {
    const result = await this.query<AttemptSql>(
      `INSERT INTO scan_attempts (
         client_event_id, volunteer_assignment_id, scanner_user_id, credential_id, participant_id,
         entry_channel, purpose, result, presented_token_digest, manual_reference_digest,
         client_scanned_at, received_at, processed_at, request_fingerprint, failure_code
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), now(), $12, $13)
       RETURNING id, received_at`,
      [
        input.clientEventId,
        input.volunteerAssignmentId,
        input.scannerUserId,
        input.credentialId,
        input.participantId,
        input.entryChannel,
        input.purpose,
        input.result,
        input.presentedTokenDigest,
        input.manualReferenceDigest,
        input.clientScannedAt,
        input.requestFingerprint,
        input.failureCode,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Scan attempt insert did not return a row.');
    return { id: row.id, receivedAt: row.received_at };
  }

  async insertRedemption(input: NewRedemption): Promise<{ id: string; redeemedAt: Date }> {
    const result = await this.query<InsertedRedemptionSql>(
      `INSERT INTO food_redemptions (
         entitlement_id, scan_attempt_id, redeemed_by_user_id, volunteer_assignment_id, station_id,
         redeemed_at, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, now(), $6)
       RETURNING id, redeemed_at`,
      [
        input.entitlementId,
        input.scanAttemptId,
        input.redeemedByUserId,
        input.volunteerAssignmentId,
        input.stationId,
        input.idempotencyKey,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Redemption insert did not return a row.');
    return { id: row.id, redeemedAt: row.redeemed_at };
  }
}

interface IdSql extends QueryResultRow {
  id: string;
}

interface ParticipantIdSql extends QueryResultRow {
  participant_id: string;
}

interface AssignmentSql extends QueryResultRow {
  id: string;
  edition_id: string;
  meal_service_id: string | null;
  station_id: string | null;
}

interface CredentialSql extends QueryResultRow {
  id: string;
  participant_id: string;
  edition_id: string;
  signing_key_wrapped: Buffer;
  revoked: boolean;
}

interface ParticipantSql extends QueryResultRow {
  display_name: string;
  sangam_id: string | null;
}

interface MealServiceSql extends QueryResultRow {
  id: string;
  edition_id: string;
  meal_period: string;
  status: string;
}

interface RedemptionSql extends QueryResultRow {
  id: string;
  redeemed_at: Date;
  redeemed_by_user_id: string;
  station_name: string;
}

interface AttemptSql extends QueryResultRow {
  id: string;
  received_at: Date;
}

interface InsertedRedemptionSql extends QueryResultRow {
  id: string;
  redeemed_at: Date;
}
