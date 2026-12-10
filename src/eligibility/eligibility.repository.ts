import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';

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

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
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
