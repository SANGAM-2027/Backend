import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';

export interface VolunteerRow {
  id: string;
  userId: string;
  displayName: string;
  status: string;
}

export interface VolunteerListRow {
  id: string;
  displayName: string;
  status: string;
  activeAssignmentCount: number;
}

export interface NewAssignment {
  volunteerId: string;
  editionId: string;
  assignmentType: string;
  mealServiceId: string | null;
  stationId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  assignedByUserId: string;
}

export interface AssignmentRow extends NewAssignment {
  id: string;
  assignedAt: Date;
}

export interface OwnAssignmentRow {
  id: string;
  editionId: string;
  assignmentType: string;
  startsAt: Date | null;
  endsAt: Date | null;
  mealService: { id: string; mealPeriod: string; serviceDate: string; status: string; locationName: string | null } | null;
  station: { id: string; displayName: string } | null;
}

export interface VolunteersUnitOfWork {
  readonly audit: AuditStore;
  /** The profile, only if its user holds an active volunteer role in the edition. */
  findVolunteerInEdition(volunteerId: string, editionId: string): Promise<VolunteerRow | null>;
  findMealService(mealServiceId: string): Promise<{ id: string; editionId: string; status: string } | null>;
  findStation(stationId: string): Promise<{ id: string; mealServiceId: string; status: string } | null>;
  /** Locks the volunteer's open assignments so two identical grants cannot both commit. */
  hasActiveDuplicate(input: NewAssignment): Promise<boolean>;
  insertAssignment(input: NewAssignment): Promise<AssignmentRow>;
  listVolunteers(editionId: string, afterId: string | null, limit: number): Promise<VolunteerListRow[]>;
  findProfileIdByUser(userId: string): Promise<string | null>;
  /** Assignments that are not revoked and have not ended. */
  listOwnAssignments(volunteerId: string, editionId: string | null, afterId: string | null, limit: number): Promise<OwnAssignmentRow[]>;
}

@Injectable()
export abstract class VolunteersRepository {
  abstract transaction<T>(work: (unit: VolunteersUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgVolunteersRepository extends VolunteersRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: VolunteersUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgVolunteersUnitOfWork(query)));
  }
}

export class PgVolunteersUnitOfWork implements VolunteersUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.audit = new PgAuditStore(query);
  }

  async findVolunteerInEdition(volunteerId: string, editionId: string): Promise<VolunteerRow | null> {
    const result = await this.query<VolunteerSql>(
      `SELECT v.id, v.user_id, v.display_name, v.status
       FROM volunteer_profiles v
       WHERE v.id = $1
         AND EXISTS (
           SELECT 1
           FROM user_role_assignments ura
           JOIN roles r ON r.id = ura.role_id
           WHERE ura.user_id = v.user_id
             AND r.role_key = 'volunteer'
             AND ura.edition_id = $2
             AND ura.revoked_at IS NULL
             AND (ura.expires_at IS NULL OR ura.expires_at > now())
         )
       FOR SHARE OF v`,
      [volunteerId, editionId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, userId: row.user_id, displayName: row.display_name, status: row.status } : null;
  }

  async findMealService(mealServiceId: string): Promise<{ id: string; editionId: string; status: string } | null> {
    const result = await this.query<ServiceSql>(
      'SELECT id, edition_id, status FROM meal_services WHERE id = $1 FOR SHARE',
      [mealServiceId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, editionId: row.edition_id, status: row.status } : null;
  }

  async findStation(stationId: string): Promise<{ id: string; mealServiceId: string; status: string } | null> {
    const result = await this.query<StationSql>(
      'SELECT id, meal_service_id, status FROM service_stations WHERE id = $1 FOR SHARE',
      [stationId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, mealServiceId: row.meal_service_id, status: row.status } : null;
  }

  async hasActiveDuplicate(input: NewAssignment): Promise<boolean> {
    // Locking the profile row serializes grants for one volunteer.
    await this.query('SELECT 1 FROM volunteer_profiles WHERE id = $1 FOR UPDATE', [input.volunteerId]);
    const result = await this.query(
      `SELECT 1
       FROM volunteer_assignments
       WHERE volunteer_id = $1
         AND edition_id = $2
         AND assignment_type = $3
         AND meal_service_id IS NOT DISTINCT FROM $4::uuid
         AND station_id IS NOT DISTINCT FROM $5::uuid
         AND revoked_at IS NULL
         AND (ends_at IS NULL OR ends_at > now())`,
      [input.volunteerId, input.editionId, input.assignmentType, input.mealServiceId, input.stationId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async insertAssignment(input: NewAssignment): Promise<AssignmentRow> {
    const result = await this.query<InsertedSql>(
      `INSERT INTO volunteer_assignments (
         volunteer_id, edition_id, assignment_type, meal_service_id, station_id, starts_at, ends_at, assigned_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, assigned_at`,
      [
        input.volunteerId,
        input.editionId,
        input.assignmentType,
        input.mealServiceId,
        input.stationId,
        input.startsAt,
        input.endsAt,
        input.assignedByUserId,
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Assignment insert did not return a row.');
    return { ...input, id: row.id, assignedAt: row.assigned_at };
  }

  async listVolunteers(editionId: string, afterId: string | null, limit: number): Promise<VolunteerListRow[]> {
    const result = await this.query<VolunteerListSql>(
      `SELECT v.id, v.display_name, v.status,
              (
                SELECT count(*)::int
                FROM volunteer_assignments a
                WHERE a.volunteer_id = v.id
                  AND a.edition_id = $1
                  AND a.revoked_at IS NULL
                  AND (a.ends_at IS NULL OR a.ends_at > now())
              ) AS active_assignment_count
       FROM volunteer_profiles v
       WHERE EXISTS (
           SELECT 1
           FROM user_role_assignments ura
           JOIN roles r ON r.id = ura.role_id
           WHERE ura.user_id = v.user_id
             AND r.role_key = 'volunteer'
             AND ura.edition_id = $1
             AND ura.revoked_at IS NULL
             AND (ura.expires_at IS NULL OR ura.expires_at > now())
         )
         AND ($2::uuid IS NULL OR v.id > $2)
       ORDER BY v.id
       LIMIT $3`,
      [editionId, afterId, limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      status: row.status,
      activeAssignmentCount: row.active_assignment_count,
    }));
  }

  async findProfileIdByUser(userId: string): Promise<string | null> {
    const result = await this.query<IdSql>(
      `SELECT id FROM volunteer_profiles WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
    return result.rows[0]?.id ?? null;
  }

  async listOwnAssignments(
    volunteerId: string,
    editionId: string | null,
    afterId: string | null,
    limit: number,
  ): Promise<OwnAssignmentRow[]> {
    const result = await this.query<OwnAssignmentSql>(
      `SELECT a.id, a.edition_id, a.assignment_type, a.starts_at, a.ends_at,
              m.id AS meal_service_id, m.meal_period, m.service_date::text AS service_date,
              m.status AS meal_service_status, m.location_name,
              s.id AS station_id, s.display_name AS station_name
       FROM volunteer_assignments a
       LEFT JOIN meal_services m ON m.id = a.meal_service_id
       LEFT JOIN service_stations s ON s.id = a.station_id
       WHERE a.volunteer_id = $1
         AND a.revoked_at IS NULL
         AND (a.ends_at IS NULL OR a.ends_at > now())
         AND ($2::uuid IS NULL OR a.edition_id = $2)
         AND ($3::uuid IS NULL OR a.id > $3)
       ORDER BY a.id
       LIMIT $4`,
      [volunteerId, editionId, afterId, limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      editionId: row.edition_id,
      assignmentType: row.assignment_type,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      mealService: row.meal_service_id
        ? {
            id: row.meal_service_id,
            mealPeriod: row.meal_period!,
            serviceDate: row.service_date!,
            status: row.meal_service_status!,
            locationName: row.location_name,
          }
        : null,
      station: row.station_id ? { id: row.station_id, displayName: row.station_name! } : null,
    }));
  }
}

interface IdSql extends QueryResultRow {
  id: string;
}

interface VolunteerSql extends QueryResultRow {
  id: string;
  user_id: string;
  display_name: string;
  status: string;
}

interface ServiceSql extends QueryResultRow {
  id: string;
  edition_id: string;
  status: string;
}

interface StationSql extends QueryResultRow {
  id: string;
  meal_service_id: string;
  status: string;
}

interface InsertedSql extends QueryResultRow {
  id: string;
  assigned_at: Date;
}

interface VolunteerListSql extends QueryResultRow {
  id: string;
  display_name: string;
  status: string;
  active_assignment_count: number;
}

interface OwnAssignmentSql extends QueryResultRow {
  id: string;
  edition_id: string;
  assignment_type: string;
  starts_at: Date | null;
  ends_at: Date | null;
  meal_service_id: string | null;
  meal_period: string | null;
  service_date: string | null;
  meal_service_status: string | null;
  location_name: string | null;
  station_id: string | null;
  station_name: string | null;
}
