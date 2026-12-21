import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';

export interface AnnouncementRow {
  id: string;
  message: string;
  isActive: boolean;
  expiresAt: Date | null;
  createdByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewAnnouncement {
  message: string;
  isActive: boolean;
  expiresAt: Date | null;
  createdByUserId: string;
}

/** Fields left undefined keep their stored value; `expiresAt: null` clears the expiry. */
export interface AnnouncementChanges {
  message?: string;
  isActive?: boolean;
  expiresAt?: Date | null;
}

export interface AnnouncementsUnitOfWork {
  readonly audit: AuditStore;
  listAll(limit: number): Promise<AnnouncementRow[]>;
  insert(input: NewAnnouncement): Promise<AnnouncementRow>;
  /** Returns null when the announcement does not exist. */
  update(id: string, changes: AnnouncementChanges): Promise<AnnouncementRow | null>;
  delete(id: string): Promise<boolean>;
}

@Injectable()
export abstract class AnnouncementsRepository {
  /** Active, unexpired announcements by the database clock, newest first. Runs outside a transaction. */
  abstract listActive(limit: number): Promise<AnnouncementRow[]>;
  abstract transaction<T>(work: (unit: AnnouncementsUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgAnnouncementsRepository extends AnnouncementsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async listActive(limit: number): Promise<AnnouncementRow[]> {
    const result = await this.database.query<AnnouncementSql>(
      `SELECT ${COLUMNS}
       FROM announcements
       WHERE is_active AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at DESC, id DESC
       LIMIT $1`,
      [limit],
    );
    return result.rows.map(toRow);
  }

  transaction<T>(work: (unit: AnnouncementsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgAnnouncementsUnitOfWork(query)));
  }
}

const COLUMNS = 'id, message, is_active, expires_at, created_by_user_id, created_at, updated_at';

export class PgAnnouncementsUnitOfWork implements AnnouncementsUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.audit = new PgAuditStore(query);
  }

  async listAll(limit: number): Promise<AnnouncementRow[]> {
    const result = await this.query<AnnouncementSql>(
      `SELECT ${COLUMNS} FROM announcements ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit],
    );
    return result.rows.map(toRow);
  }

  async insert(input: NewAnnouncement): Promise<AnnouncementRow> {
    const result = await this.query<AnnouncementSql>(
      `INSERT INTO announcements (message, is_active, expires_at, created_by_user_id)
       VALUES ($1, $2, $3, $4)
       RETURNING ${COLUMNS}`,
      [input.message, input.isActive, input.expiresAt, input.createdByUserId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Announcement insert did not return a row.');
    return toRow(row);
  }

  async update(id: string, changes: AnnouncementChanges): Promise<AnnouncementRow | null> {
    const result = await this.query<AnnouncementSql>(
      `UPDATE announcements
       SET message = COALESCE($2::varchar, message),
           is_active = COALESCE($3::boolean, is_active),
           expires_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE expires_at END,
           updated_at = now()
       WHERE id = $1
       RETURNING ${COLUMNS}`,
      [
        id,
        changes.message ?? null,
        changes.isActive ?? null,
        changes.expiresAt !== undefined,
        changes.expiresAt ?? null,
      ],
    );
    const row = result.rows[0];
    return row ? toRow(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.query('DELETE FROM announcements WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }
}

function toRow(row: AnnouncementSql): AnnouncementRow {
  return {
    id: row.id,
    message: row.message,
    isActive: row.is_active,
    expiresAt: row.expires_at,
    createdByUserId: row.created_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface AnnouncementSql extends QueryResultRow {
  id: string;
  message: string;
  is_active: boolean;
  expires_at: Date | null;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}
