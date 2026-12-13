import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';

export interface MealServiceRow {
  id: string;
  editionId: string;
  serviceKey: string;
  mealPeriod: string;
  /** Calendar date as `YYYY-MM-DD`; never converted through a local time zone. */
  serviceDate: string;
  startsAt: Date | null;
  endsAt: Date | null;
  locationName: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewMealService {
  editionId: string;
  serviceKey: string;
  mealPeriod: string;
  serviceDate: string;
  startsAt: Date | null;
  endsAt: Date | null;
  locationName: string | null;
}

export type MealServiceInsert = { row: MealServiceRow } | { conflict: 'service_key' | 'period' };

export interface StationRow {
  id: string;
  mealServiceId: string;
  stationCode: string;
  displayName: string;
  status: string;
  createdAt: Date;
}

export interface EntitlementIssue {
  mealServiceId: string;
  editionId: string;
  issuedByUserId: string;
  /** Explicit list; null means every eligible participant in the edition. */
  requested: { participantId: string; registrationId: string | null }[] | null;
  /** Only used when `requested` is null; null means every registration type. */
  registrationTypes: string[] | null;
}

/** One row per eligible candidate; `entitlementId` is null when an active entitlement already existed. */
export interface EntitlementIssueRow {
  participantId: string;
  entitlementId: string | null;
}

export interface MealsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  editionStatus(editionId: string): Promise<string | null>;
  insertMealService(input: NewMealService): Promise<MealServiceInsert>;
  lockMealService(mealServiceId: string): Promise<MealServiceRow | null>;
  findMealService(mealServiceId: string): Promise<MealServiceRow | null>;
  /** Ordered by id; `afterId` is the last id of the previous page. */
  listMealServices(editionId: string, afterId: string | null, limit: number): Promise<MealServiceRow[]>;
  /** Ordered by id; `afterId` is the last id of the previous page. */
  listStations(mealServiceId: string, afterId: string | null, limit: number): Promise<StationRow[]>;
  updateMealServiceStatus(mealServiceId: string, status: string): Promise<MealServiceRow>;
  /** Returns null when the station code is already used in this service. */
  insertStation(mealServiceId: string, stationCode: string, displayName: string): Promise<StationRow | null>;
  /**
   * Inserts one active entitlement per candidate that holds an `eligible` decision on a
   * registration in the service edition. Candidates without one are not returned at all.
   */
  issueEntitlements(input: EntitlementIssue): Promise<EntitlementIssueRow[]>;
}

@Injectable()
export abstract class MealsRepository {
  abstract transaction<T>(work: (unit: MealsUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgMealsRepository extends MealsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: MealsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgMealsUnitOfWork(query)));
  }
}

export class PgMealsUnitOfWork implements MealsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
  }

  async editionStatus(editionId: string): Promise<string | null> {
    const result = await this.query<StatusSql>('SELECT status FROM editions WHERE id = $1 FOR SHARE', [editionId]);
    return result.rows[0]?.status ?? null;
  }

  async insertMealService(input: NewMealService): Promise<MealServiceInsert> {
    const result = await this.query<MealServiceSql>(
      `INSERT INTO meal_services (
         edition_id, service_key, meal_period, service_date, starts_at, ends_at, location_name, status
       )
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, 'draft')
       ON CONFLICT DO NOTHING
       RETURNING id, edition_id, service_key, meal_period, service_date::text AS service_date,
                 starts_at, ends_at, location_name, status, created_at, updated_at`,
      [input.editionId, input.serviceKey, input.mealPeriod, input.serviceDate, input.startsAt, input.endsAt, input.locationName],
    );
    const row = result.rows[0];
    if (row) return { row: toMealService(row) };
    const keyTaken = await this.query(
      'SELECT 1 FROM meal_services WHERE edition_id = $1 AND service_key = $2',
      [input.editionId, input.serviceKey],
    );
    return { conflict: (keyTaken.rowCount ?? 0) > 0 ? 'service_key' : 'period' };
  }

  async lockMealService(mealServiceId: string): Promise<MealServiceRow | null> {
    const result = await this.query<MealServiceSql>(
      `SELECT id, edition_id, service_key, meal_period, service_date::text AS service_date,
                 starts_at, ends_at, location_name, status, created_at, updated_at FROM meal_services WHERE id = $1 FOR UPDATE`,
      [mealServiceId],
    );
    const row = result.rows[0];
    return row ? toMealService(row) : null;
  }

  async findMealService(mealServiceId: string): Promise<MealServiceRow | null> {
    const result = await this.query<MealServiceSql>(
      `SELECT id, edition_id, service_key, meal_period, service_date::text AS service_date,
                 starts_at, ends_at, location_name, status, created_at, updated_at FROM meal_services WHERE id = $1`,
      [mealServiceId],
    );
    const row = result.rows[0];
    return row ? toMealService(row) : null;
  }

  async listMealServices(editionId: string, afterId: string | null, limit: number): Promise<MealServiceRow[]> {
    const result = await this.query<MealServiceSql>(
      `SELECT id, edition_id, service_key, meal_period, service_date::text AS service_date,
              starts_at, ends_at, location_name, status, created_at, updated_at
       FROM meal_services
       WHERE edition_id = $1
         AND ($2::uuid IS NULL OR id > $2)
       ORDER BY id
       LIMIT $3`,
      [editionId, afterId, limit],
    );
    return result.rows.map(toMealService);
  }

  async listStations(mealServiceId: string, afterId: string | null, limit: number): Promise<StationRow[]> {
    const result = await this.query<StationSql>(
      `SELECT id, meal_service_id, station_code, display_name, status, created_at
       FROM service_stations
       WHERE meal_service_id = $1
         AND ($2::uuid IS NULL OR id > $2)
       ORDER BY id
       LIMIT $3`,
      [mealServiceId, afterId, limit],
    );
    return result.rows.map(toStation);
  }

  async updateMealServiceStatus(mealServiceId: string, status: string): Promise<MealServiceRow> {
    const result = await this.query<MealServiceSql>(
      `UPDATE meal_services SET status = $2, updated_at = now()
       WHERE id = $1
       RETURNING id, edition_id, service_key, meal_period, service_date::text AS service_date,
                 starts_at, ends_at, location_name, status, created_at, updated_at`,
      [mealServiceId, status],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Meal service update did not return a row.');
    return toMealService(row);
  }

  async insertStation(mealServiceId: string, stationCode: string, displayName: string): Promise<StationRow | null> {
    const result = await this.query<StationSql>(
      `INSERT INTO service_stations (meal_service_id, station_code, display_name, status)
       VALUES ($1, $2, $3, 'active')
       ON CONFLICT (meal_service_id, station_code) DO NOTHING
       RETURNING id, meal_service_id, station_code, display_name, status, created_at`,
      [mealServiceId, stationCode, displayName],
    );
    const row = result.rows[0];
    return row ? toStation(row) : null;
  }

  async issueEntitlements(input: EntitlementIssue): Promise<EntitlementIssueRow[]> {
    const requested = input.requested;
    const result = await this.query<IssueSql>(
      `WITH requested AS (
         SELECT q.participant_id, q.registration_id
         FROM unnest($5::uuid[], $6::uuid[]) AS q(participant_id, registration_id)
       ),
       candidates AS (
         SELECT DISTINCT ON (e.participant_id) e.participant_id, e.registration_id
         FROM registration_participant_eligibility e
         JOIN participant_registrations r ON r.id = e.registration_id
         WHERE r.edition_id = $2
           AND e.status = 'eligible'
           AND ($4::varchar[] IS NULL OR r.registration_type = ANY ($4::varchar[]))
           AND (
             NOT $7::boolean
             OR EXISTS (
               SELECT 1 FROM requested q
               WHERE q.participant_id = e.participant_id
                 AND (q.registration_id IS NULL OR q.registration_id = e.registration_id)
             )
           )
         ORDER BY e.participant_id, r.submitted_at, e.registration_id
       ),
       inserted AS (
         INSERT INTO food_entitlements (
           meal_service_id, participant_id, registration_id, unit_number, status, issued_at, issued_by_user_id
         )
         SELECT $1, c.participant_id, c.registration_id, 1, 'active', now(), $3
         FROM candidates c
         ORDER BY c.participant_id
         ON CONFLICT (meal_service_id, participant_id) WHERE status = 'active' DO NOTHING
         RETURNING id, participant_id
       )
       SELECT c.participant_id, i.id AS entitlement_id
       FROM candidates c
       LEFT JOIN inserted i ON i.participant_id = c.participant_id
       ORDER BY c.participant_id`,
      [
        input.mealServiceId,
        input.editionId,
        input.issuedByUserId,
        requested === null ? input.registrationTypes : null,
        requested?.map((item) => item.participantId) ?? [],
        requested?.map((item) => item.registrationId) ?? [],
        requested !== null,
      ],
    );
    return result.rows.map((row) => ({ participantId: row.participant_id, entitlementId: row.entitlement_id }));
  }
}

function toMealService(row: MealServiceSql): MealServiceRow {
  return {
    id: row.id,
    editionId: row.edition_id,
    serviceKey: row.service_key,
    mealPeriod: row.meal_period,
    serviceDate: row.service_date,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    locationName: row.location_name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toStation(row: StationSql): StationRow {
  return {
    id: row.id,
    mealServiceId: row.meal_service_id,
    stationCode: row.station_code,
    displayName: row.display_name,
    status: row.status,
    createdAt: row.created_at,
  };
}

interface StatusSql extends QueryResultRow {
  status: string;
}

interface MealServiceSql extends QueryResultRow {
  id: string;
  edition_id: string;
  service_key: string;
  meal_period: string;
  service_date: string;
  starts_at: Date | null;
  ends_at: Date | null;
  location_name: string | null;
  status: string;
  created_at: Date;
  updated_at: Date;
}

interface StationSql extends QueryResultRow {
  id: string;
  meal_service_id: string;
  station_code: string;
  display_name: string;
  status: string;
  created_at: Date;
}

interface IssueSql extends QueryResultRow {
  participant_id: string;
  entitlement_id: string | null;
}
