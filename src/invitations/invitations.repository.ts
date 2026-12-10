import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';

export interface NewInvitation {
  emailNormalized: string;
  roleKey: string;
  editionId: string;
  stationId: string | null;
  tokenDigest: Buffer;
  createdByUserId: string;
  expiresAt: Date;
}

export interface InvitationsUnitOfWork {
  readonly audit: AuditStore;
  findEditionStatus(editionId: string): Promise<string | null>;
  /** The edition that owns a meal-service station, or null when the station does not exist. */
  findStationEdition(stationId: string): Promise<string | null>;
  findUserEmail(userId: string): Promise<string | null>;
  /** Serializes invitations for the same email, role, and edition until the transaction ends. */
  lockInvitationTarget(emailNormalized: string, roleKey: string, editionId: string): Promise<void>;
  hasPendingInvitation(emailNormalized: string, roleKey: string, editionId: string): Promise<boolean>;
  /** Returns null when the role key is not in the catalog. */
  insertInvitation(input: NewInvitation): Promise<{ id: string; expiresAt: Date } | null>;
}

@Injectable()
export abstract class InvitationsRepository {
  abstract transaction<T>(work: (unit: InvitationsUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgInvitationsRepository extends InvitationsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: InvitationsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgInvitationsUnitOfWork(query)));
  }
}

export class PgInvitationsUnitOfWork implements InvitationsUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.audit = new PgAuditStore(query);
  }

  async findEditionStatus(editionId: string): Promise<string | null> {
    const result = await this.query<StatusSql>('SELECT status FROM editions WHERE id = $1', [editionId]);
    return result.rows[0]?.status ?? null;
  }

  async findStationEdition(stationId: string): Promise<string | null> {
    const result = await this.query<EditionIdSql>(
      `SELECT m.edition_id
       FROM service_stations s
       JOIN meal_services m ON m.id = s.meal_service_id
       WHERE s.id = $1`,
      [stationId],
    );
    return result.rows[0]?.edition_id ?? null;
  }

  async findUserEmail(userId: string): Promise<string | null> {
    const result = await this.query<EmailSql>('SELECT primary_email FROM users WHERE id = $1', [userId]);
    return result.rows[0]?.primary_email ?? null;
  }

  async lockInvitationTarget(emailNormalized: string, roleKey: string, editionId: string): Promise<void> {
    await this.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      ['invitation', emailNormalized, roleKey, editionId].join(':'),
    ]);
  }

  async hasPendingInvitation(emailNormalized: string, roleKey: string, editionId: string): Promise<boolean> {
    const result = await this.query(
      `SELECT 1
       FROM staff_invitations i
       JOIN roles r ON r.id = i.role_id
       WHERE i.email_normalized = $1
         AND r.role_key = $2
         AND i.edition_id = $3
         AND i.accepted_at IS NULL
         AND i.revoked_at IS NULL
         AND i.expires_at > now()
       LIMIT 1`,
      [emailNormalized, roleKey, editionId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async insertInvitation(input: NewInvitation): Promise<{ id: string; expiresAt: Date } | null> {
    const result = await this.query<InsertedSql>(
      `INSERT INTO staff_invitations (
         email_normalized, role_id, edition_id, station_id, token_digest, created_by_user_id, expires_at
       )
       SELECT $1, r.id, $3, $4, $5, $6, $7
       FROM roles r
       WHERE r.role_key = $2
       RETURNING id, expires_at`,
      [
        input.emailNormalized,
        input.roleKey,
        input.editionId,
        input.stationId,
        input.tokenDigest,
        input.createdByUserId,
        input.expiresAt,
      ],
    );
    const row = result.rows[0];
    return row ? { id: row.id, expiresAt: row.expires_at } : null;
  }
}

interface StatusSql extends QueryResultRow {
  status: string;
}

interface EditionIdSql extends QueryResultRow {
  edition_id: string;
}

interface EmailSql extends QueryResultRow {
  primary_email: string | null;
}

interface InsertedSql extends QueryResultRow {
  id: string;
  expires_at: Date;
}
