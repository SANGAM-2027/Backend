import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';
import { PgQrCredentialStore, type QrCredentialStore } from '../qr/qr-credential.store.js';

export interface RegistrationListFilter {
  editionId: string;
  eligibility: string | null;
  registrationType: string | null;
  /** Exclusive lower bound on the eligibility row id. */
  afterId: string | null;
  limit: number;
}

export interface RegistrationListRow {
  eligibilityId: string;
  registrationId: string;
  registrationReference: string;
  registrationType: string;
  participantId: string;
  displayName: string;
  sangamId: string | null;
  eligibility: string;
  hasActiveCredential: boolean;
  submittedAt: Date | null;
  decidedAt: Date | null;
}

export interface EligibilityRow {
  id: string;
  registrationId: string;
  participantId: string;
  editionId: string;
  status: string;
  sangamId: string | null;
  sangamIdAssignedAt: Date | null;
  editionTimeZone: string;
  editionStartsAt: Date | null;
}

export interface SangamIdAssignment {
  sangamId: string;
  assignedAt: Date;
}

export interface EligibilityUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;
  editionExists(editionId: string): Promise<boolean>;
  /** One row per person on a registration (applicant and each team member), ordered by row id. */
  listRegistrations(filter: RegistrationListFilter): Promise<RegistrationListRow[]>;
  /** Locks the decision row and the participant row for the rest of the transaction. */
  lockEligibility(registrationId: string, participantId: string): Promise<EligibilityRow | null>;
  recordDecision(
    eligibilityId: string,
    input: { status: string; decidedByUserId: string; reasonCode: string | null },
  ): Promise<Date>;
  /**
   * Increments the counter for `year` and returns the new number. The counter row stays locked
   * until the transaction ends, so concurrent decisions get consecutive numbers and a rollback
   * releases the number.
   */
  nextSangamIdNumber(year: number): Promise<number>;
  /** Sets the ID on a participant that has none. */
  assignSangamId(participantId: string, sangamId: string): Promise<SangamIdAssignment>;
}

@Injectable()
export abstract class EligibilityRepository {
  abstract transaction<T>(work: (unit: EligibilityUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgEligibilityRepository extends EligibilityRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: EligibilityUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgEligibilityUnitOfWork(query)));
  }
}

export class PgEligibilityUnitOfWork implements EligibilityUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
    this.qrCredentials = new PgQrCredentialStore(query);
  }

  async editionExists(editionId: string): Promise<boolean> {
    const result = await this.query('SELECT 1 FROM editions WHERE id = $1', [editionId]);
    return (result.rowCount ?? 0) > 0;
  }

  async listRegistrations(filter: RegistrationListFilter): Promise<RegistrationListRow[]> {
    const result = await this.query<ListSql>(
      `SELECT e.id, e.registration_id, r.registration_reference, r.registration_type, e.participant_id,
              p.display_name, p.sangam_id, e.status, r.submitted_at, e.decided_at,
              EXISTS (
                SELECT 1 FROM participant_qr_credentials c
                WHERE c.participant_id = e.participant_id
                  AND c.edition_id = r.edition_id
                  AND c.revoked_at IS NULL
              ) AS has_active_credential
       FROM registration_participant_eligibility e
       JOIN participant_registrations r ON r.id = e.registration_id
       JOIN participants p ON p.id = e.participant_id
       WHERE r.edition_id = $1
         AND ($2::varchar IS NULL OR e.status = $2)
         AND ($3::varchar IS NULL OR r.registration_type = $3)
         AND ($4::uuid IS NULL OR e.id > $4)
       ORDER BY e.id
       LIMIT $5`,
      [filter.editionId, filter.eligibility, filter.registrationType, filter.afterId, filter.limit],
    );
    return result.rows.map((row) => ({
      eligibilityId: row.id,
      registrationId: row.registration_id,
      registrationReference: row.registration_reference,
      registrationType: row.registration_type,
      participantId: row.participant_id,
      displayName: row.display_name,
      sangamId: row.sangam_id,
      eligibility: row.status,
      hasActiveCredential: row.has_active_credential,
      submittedAt: row.submitted_at,
      decidedAt: row.decided_at,
    }));
  }

  async lockEligibility(registrationId: string, participantId: string): Promise<EligibilityRow | null> {
    const result = await this.query<EligibilitySql>(
      `SELECT e.id, e.registration_id, e.participant_id, e.status, r.edition_id,
              p.sangam_id, p.sangam_id_assigned_at, ed.time_zone, ed.starts_at
       FROM registration_participant_eligibility e
       JOIN participant_registrations r ON r.id = e.registration_id
       JOIN participants p ON p.id = e.participant_id
       JOIN editions ed ON ed.id = r.edition_id
       WHERE e.registration_id = $1 AND e.participant_id = $2
       FOR UPDATE OF e, p`,
      [registrationId, participantId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      registrationId: row.registration_id,
      participantId: row.participant_id,
      editionId: row.edition_id,
      status: row.status,
      sangamId: row.sangam_id,
      sangamIdAssignedAt: row.sangam_id_assigned_at,
      editionTimeZone: row.time_zone,
      editionStartsAt: row.starts_at,
    };
  }

  async recordDecision(
    eligibilityId: string,
    input: { status: string; decidedByUserId: string; reasonCode: string | null },
  ): Promise<Date> {
    const result = await this.query<DecidedSql>(
      `UPDATE registration_participant_eligibility
       SET status = $2, decided_by_user_id = $3, decided_at = now(), reason_code = $4, updated_at = now()
       WHERE id = $1
       RETURNING decided_at`,
      [eligibilityId, input.status, input.decidedByUserId, input.reasonCode],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Eligibility update did not return a row.');
    return row.decided_at;
  }

  async nextSangamIdNumber(year: number): Promise<number> {
    const result = await this.query<CounterSql>(
      `INSERT INTO sangam_id_counters (id_year, last_number)
       VALUES ($1, 1)
       ON CONFLICT (id_year) DO UPDATE
       SET last_number = sangam_id_counters.last_number + 1, updated_at = now()
       RETURNING last_number`,
      [year],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Sangam ID counter did not return a row.');
    return row.last_number;
  }

  async assignSangamId(participantId: string, sangamId: string): Promise<SangamIdAssignment> {
    const result = await this.query<AssignedSql>(
      `UPDATE participants
       SET sangam_id = $2, sangam_id_assigned_at = now(), updated_at = now()
       WHERE id = $1 AND sangam_id IS NULL
       RETURNING sangam_id, sangam_id_assigned_at`,
      [participantId, sangamId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Participant already has a Sangam ID.');
    return { sangamId: row.sangam_id, assignedAt: row.sangam_id_assigned_at };
  }
}

interface ListSql extends QueryResultRow {
  id: string;
  registration_id: string;
  registration_reference: string;
  registration_type: string;
  participant_id: string;
  display_name: string;
  sangam_id: string | null;
  status: string;
  submitted_at: Date | null;
  decided_at: Date | null;
  has_active_credential: boolean;
}

interface CounterSql extends QueryResultRow {
  last_number: number;
}

interface EligibilitySql extends QueryResultRow {
  id: string;
  registration_id: string;
  participant_id: string;
  status: string;
  edition_id: string;
  sangam_id: string | null;
  sangam_id_assigned_at: Date | null;
  time_zone: string;
  starts_at: Date | null;
}

interface DecidedSql extends QueryResultRow {
  decided_at: Date;
}

interface AssignedSql extends QueryResultRow {
  sangam_id: string;
  sangam_id_assigned_at: Date;
}
