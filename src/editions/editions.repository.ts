import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';
import type { EventTemplate } from './event-catalog.js';

export interface EditionRow {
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

export interface EventRow {
  id: string;
  editionId: string;
  key: string;
  sportKey: string;
  displayName: string;
  status: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
  updatedAt: Date;
}

export interface LockedEventRow extends EventRow {
  editionStatus: string;
}

export interface NewEdition {
  editionKey: string;
  displayName: string;
  timeZone: string;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface EditionValues {
  status: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
  startsAt: Date | null;
  endsAt: Date | null;
}

export interface EditionsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  /** Returns null when the edition key is already taken. */
  insertEdition(input: NewEdition): Promise<EditionRow | null>;
  attachEvents(editionId: string, templates: readonly EventTemplate[], createdByUserId: string): Promise<number>;
  findEdition(editionId: string): Promise<EditionRow | null>;
  lockEdition(editionId: string): Promise<EditionRow | null>;
  /** Returns null when `expectedVersion` no longer matches. */
  updateEdition(editionId: string, expectedVersion: number, values: EditionValues): Promise<EditionRow | null>;
  listEvents(editionId: string): Promise<EventRow[]>;
  /** Published events only, ordered by id; `afterId` is the last id of the previous page. */
  listPublishedEvents(editionId: string, afterId: string | null, limit: number): Promise<EventRow[]>;
  lockEvent(eventId: string): Promise<LockedEventRow | null>;
  updateEventStatus(eventId: string, status: string): Promise<EventRow>;
}

@Injectable()
export abstract class EditionsRepository {
  abstract transaction<T>(work: (unit: EditionsUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgEditionsRepository extends EditionsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: EditionsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgEditionsUnitOfWork(query)));
  }
}

export class PgEditionsUnitOfWork implements EditionsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
  }

  async insertEdition(input: NewEdition): Promise<EditionRow | null> {
    const result = await this.query<EditionSql>(
      `INSERT INTO editions (edition_key, display_name, status, time_zone, starts_at, ends_at)
       VALUES ($1, $2, 'draft', $3, $4, $5)
       ON CONFLICT (edition_key) DO NOTHING
       RETURNING id, edition_key, display_name, status, time_zone, registration_opens_at,
               registration_closes_at, starts_at, ends_at, version, created_at, updated_at`,
      [input.editionKey, input.displayName, input.timeZone, input.startsAt, input.endsAt],
    );
    const row = result.rows[0];
    return row ? toEdition(row) : null;
  }

  async attachEvents(editionId: string, templates: readonly EventTemplate[], createdByUserId: string): Promise<number> {
    const result = await this.query(
      `INSERT INTO events (
         edition_id, sport_id, event_key, display_name, description, format, venue, status, created_by_user_id
       )
       SELECT $1, s.id, t.event_key, t.display_name, t.description, t.format, t.venue, 'draft', $2
       FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
         AS t(event_key, sport_key, display_name, description, format, venue)
       JOIN sports s ON s.sport_key = t.sport_key AND s.active
       ON CONFLICT (edition_id, event_key) DO NOTHING`,
      [
        editionId,
        createdByUserId,
        templates.map((item) => item.key),
        templates.map((item) => item.sportKey),
        templates.map((item) => item.displayName),
        templates.map((item) => item.description),
        templates.map((item) => item.format),
        templates.map((item) => item.venue),
      ],
    );
    return result.rowCount ?? 0;
  }

  async findEdition(editionId: string): Promise<EditionRow | null> {
    const result = await this.query<EditionSql>(`SELECT id, edition_key, display_name, status, time_zone, registration_opens_at,
               registration_closes_at, starts_at, ends_at, version, created_at, updated_at FROM editions WHERE id = $1`, [editionId]);
    const row = result.rows[0];
    return row ? toEdition(row) : null;
  }

  async lockEdition(editionId: string): Promise<EditionRow | null> {
    const result = await this.query<EditionSql>(
      `SELECT id, edition_key, display_name, status, time_zone, registration_opens_at,
               registration_closes_at, starts_at, ends_at, version, created_at, updated_at FROM editions WHERE id = $1 FOR UPDATE`,
      [editionId],
    );
    const row = result.rows[0];
    return row ? toEdition(row) : null;
  }

  async updateEdition(editionId: string, expectedVersion: number, values: EditionValues): Promise<EditionRow | null> {
    const result = await this.query<EditionSql>(
      `UPDATE editions
       SET status = $3,
           registration_opens_at = $4,
           registration_closes_at = $5,
           starts_at = $6,
           ends_at = $7,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING id, edition_key, display_name, status, time_zone, registration_opens_at,
               registration_closes_at, starts_at, ends_at, version, created_at, updated_at`,
      [
        editionId,
        expectedVersion,
        values.status,
        values.registrationOpensAt,
        values.registrationClosesAt,
        values.startsAt,
        values.endsAt,
      ],
    );
    const row = result.rows[0];
    return row ? toEdition(row) : null;
  }

  async listEvents(editionId: string): Promise<EventRow[]> {
    const result = await this.query<EventSql>(
      `SELECT e.id, e.edition_id, e.event_key, s.sport_key, e.display_name, e.status,
              e.registration_opens_at, e.registration_closes_at, e.updated_at
       FROM events e
       JOIN sports s ON s.id = e.sport_id
       WHERE e.edition_id = $1
       ORDER BY e.event_key`,
      [editionId],
    );
    return result.rows.map(toEvent);
  }

  async listPublishedEvents(editionId: string, afterId: string | null, limit: number): Promise<EventRow[]> {
    const result = await this.query<EventSql>(
      `SELECT e.id, e.edition_id, e.event_key, s.sport_key, e.display_name, e.status,
              e.registration_opens_at, e.registration_closes_at, e.updated_at
       FROM events e
       JOIN sports s ON s.id = e.sport_id
       WHERE e.edition_id = $1
         AND e.status = 'published'
         AND ($2::uuid IS NULL OR e.id > $2)
       ORDER BY e.id
       LIMIT $3`,
      [editionId, afterId, limit],
    );
    return result.rows.map(toEvent);
  }

  async lockEvent(eventId: string): Promise<LockedEventRow | null> {
    const result = await this.query<LockedEventSql>(
      `SELECT e.id, e.edition_id, e.event_key, s.sport_key, e.display_name, e.status,
              e.registration_opens_at, e.registration_closes_at, e.updated_at,
              ed.status AS edition_status
       FROM events e
       JOIN sports s ON s.id = e.sport_id
       JOIN editions ed ON ed.id = e.edition_id
       WHERE e.id = $1
       FOR UPDATE OF e`,
      [eventId],
    );
    const row = result.rows[0];
    return row ? { ...toEvent(row), editionStatus: row.edition_status } : null;
  }

  async updateEventStatus(eventId: string, status: string): Promise<EventRow> {
    const result = await this.query<EventSql>(
      `UPDATE events e
       SET status = $2, updated_at = now()
       FROM sports s
       WHERE e.id = $1 AND s.id = e.sport_id
       RETURNING e.id, e.edition_id, e.event_key, s.sport_key, e.display_name, e.status,
                 e.registration_opens_at, e.registration_closes_at, e.updated_at`,
      [eventId, status],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Event update did not return a row.');
    return toEvent(row);
  }
}

function toEdition(row: EditionSql): EditionRow {
  return {
    id: row.id,
    editionKey: row.edition_key,
    displayName: row.display_name,
    status: row.status,
    timeZone: row.time_zone,
    registrationOpensAt: row.registration_opens_at,
    registrationClosesAt: row.registration_closes_at,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toEvent(row: EventSql): EventRow {
  return {
    id: row.id,
    editionId: row.edition_id,
    key: row.event_key,
    sportKey: row.sport_key,
    displayName: row.display_name,
    status: row.status,
    registrationOpensAt: row.registration_opens_at,
    registrationClosesAt: row.registration_closes_at,
    updatedAt: row.updated_at,
  };
}

interface EditionSql extends QueryResultRow {
  id: string;
  edition_key: string;
  display_name: string;
  status: string;
  time_zone: string;
  registration_opens_at: Date | null;
  registration_closes_at: Date | null;
  starts_at: Date | null;
  ends_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface EventSql extends QueryResultRow {
  id: string;
  edition_id: string;
  event_key: string;
  sport_key: string;
  display_name: string;
  status: string;
  registration_opens_at: Date | null;
  registration_closes_at: Date | null;
  updated_at: Date;
}

interface LockedEventSql extends EventSql {
  edition_status: string;
}
