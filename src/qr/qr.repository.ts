import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';
import { PgQrCredentialStore, type QrCredentialStore } from './qr-credential.store.js';

export interface DisplayCredentialRow {
  id: string;
  editionId: string;
  wrappedKey: Buffer;
  issuedAt: Date;
  /** The participant still has an `eligible` decision on a registration in this edition. */
  eligible: boolean;
}

export interface SangamIdRow {
  sangamId: string | null;
  assignedAt: Date | null;
}
export interface ParticipantPassRow {
  displayName: string;
  sangamId: string | null;
  registrationReference: string | null;
  events: string[];
}

export interface QrUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;
  linkedParticipantIds(userId: string): Promise<string[]>;
  findSangamId(participantId: string): Promise<SangamIdRow | null>;
  findParticipantPass(participantId: string, editionId: string): Promise<ParticipantPassRow>;
  listActiveCredentials(participantId: string): Promise<DisplayCredentialRow[]>;
  editionExists(editionId: string): Promise<boolean>;
  lockEligibleWithoutCredential(editionId: string): Promise<string[]>;
}


@Injectable()
export abstract class QrRepository {
  abstract transaction<T>(work: (unit: QrUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgQrRepository extends QrRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: QrUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgQrUnitOfWork(query)));
  }
}

export class PgQrUnitOfWork implements QrUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  readonly qrCredentials: QrCredentialStore;
  async findParticipantPass(participantId: string, editionId: string): Promise<ParticipantPassRow> {
    const profileResult = await this.query<ParticipantPassSql>(
      `SELECT p.display_name,
              p.sangam_id,
              r.registration_reference
       FROM participants p
       LEFT JOIN participant_registrations r
         ON r.participant_id = p.id AND r.edition_id = $2
       WHERE p.id = $1
       ORDER BY r.submitted_at DESC NULLS LAST
       LIMIT 1`,
      [participantId, editionId],
    );
    const profile = profileResult.rows[0];

    const eventsResult = await this.query<EnrolledEventSql>(
      `SELECT DISTINCT e.display_name
       FROM event_registrations er
       JOIN events e ON e.id = er.event_id
       WHERE er.participant_id = $1
         AND e.edition_id = $2
         AND er.status NOT IN ('cancelled', 'withdrawn')
       ORDER BY e.display_name`,
      [participantId, editionId],
    );

    return {
      displayName: profile?.display_name ?? 'Participant',
      sangamId: profile?.sangam_id ?? null,
      registrationReference: profile?.registration_reference ?? null,
      events: eventsResult.rows.map((row) => row.display_name),
    };
  }


  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
    this.qrCredentials = new PgQrCredentialStore(query);
  }

  async linkedParticipantIds(userId: string): Promise<string[]> {
    const result = await this.query<ParticipantIdSql>(
      `SELECT participant_id
       FROM participant_account_links
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at, participant_id`,
      [userId],
    );
    return result.rows.map((row) => row.participant_id);
  }

  async findSangamId(participantId: string): Promise<SangamIdRow | null> {
    const result = await this.query<SangamIdSql>(
      'SELECT sangam_id, sangam_id_assigned_at FROM participants WHERE id = $1',
      [participantId],
    );
    const row = result.rows[0];
    return row ? { sangamId: row.sangam_id, assignedAt: row.sangam_id_assigned_at } : null;
  }

  async listActiveCredentials(participantId: string): Promise<DisplayCredentialRow[]> {
    const result = await this.query<CredentialSql>(
      `SELECT c.id, c.edition_id, c.signing_key_wrapped, c.issued_at,
              EXISTS (
                SELECT 1
                FROM registration_participant_eligibility e
                JOIN participant_registrations r ON r.id = e.registration_id
                WHERE e.participant_id = c.participant_id
                  AND r.edition_id = c.edition_id
                  AND e.status = 'eligible'
              ) AS eligible
       FROM participant_qr_credentials c
       WHERE c.participant_id = $1 AND c.revoked_at IS NULL
       ORDER BY c.issued_at, c.id`,
      [participantId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      editionId: row.edition_id,
      wrappedKey: row.signing_key_wrapped,
      issuedAt: row.issued_at,
      eligible: row.eligible,
    }));
  }

  async editionExists(editionId: string): Promise<boolean> {
    const result = await this.query('SELECT 1 FROM editions WHERE id = $1', [editionId]);
    return (result.rowCount ?? 0) > 0;
  }

  async lockEligibleWithoutCredential(editionId: string): Promise<string[]> {
    const result = await this.query<IdSql>(
      `SELECT p.id
       FROM participants p
       WHERE EXISTS (
           SELECT 1
           FROM registration_participant_eligibility e
           JOIN participant_registrations r ON r.id = e.registration_id
           WHERE e.participant_id = p.id AND r.edition_id = $1 AND e.status = 'eligible'
         )
         AND NOT EXISTS (
           SELECT 1
           FROM participant_qr_credentials c
           WHERE c.participant_id = p.id AND c.edition_id = $1 AND c.revoked_at IS NULL
         )
       ORDER BY p.id
       FOR UPDATE OF p`,
      [editionId],
    );
    return result.rows.map((row) => row.id);
  }
}

interface ParticipantIdSql extends QueryResultRow {
  participant_id: string;
}

interface IdSql extends QueryResultRow {
  id: string;
}

interface SangamIdSql extends QueryResultRow {
  sangam_id: string | null;
  sangam_id_assigned_at: Date | null;
}

interface CredentialSql extends QueryResultRow {
  id: string;
  edition_id: string;
  signing_key_wrapped: Buffer;
  issued_at: Date;
  eligible: boolean;
}
interface ParticipantPassSql extends QueryResultRow {
  display_name: string;
  sangam_id: string | null;
  registration_reference: string | null;
}

interface EnrolledEventSql extends QueryResultRow {
  display_name: string;
}

