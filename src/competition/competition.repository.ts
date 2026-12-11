import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';

export interface EventContext {
  id: string;
  editionId: string;
  eventKey: string;
  sportKey: string;
  status: string;
  editionStatus: string;
}

export interface VenueRow {
  id: string;
  editionId: string;
  parentVenueId: string | null;
  venueKey: string;
  displayName: string;
  kind: string;
  status: string;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewVenue {
  editionId: string;
  parentVenueId: string | null;
  venueKey: string;
  displayName: string;
  kind: string;
  notes: string | null;
  createdByUserId: string;
}

export interface ScheduleRow {
  id: string;
  editionId: string;
  eventId: string;
  eventKey: string;
  sportKey: string;
  venueId: string | null;
  venueName: string | null;
  venueKind: string | null;
  scheduleKey: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  notes: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewSchedule {
  editionId: string;
  eventId: string;
  venueId: string | null;
  scheduleKey: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  notes: string | null;
  createdByUserId: string;
}

export interface ScheduleUpdate {
  scheduleId: string;
  expectedVersion: number;
  title: string;
  startsAt: Date;
  endsAt: Date;
  venueId: string | null;
  notes: string | null;
  status: string;
}

export interface FixtureRow {
  id: string;
  editionId: string;
  eventId: string;
  eventKey: string;
  sportKey: string;
  scheduleId: string | null;
  venueId: string | null;
  fixtureKey: string;
  roundLabel: string;
  matchNumber: number;
  sideAName: string;
  sideBName: string;
  sideAInstitutionKey: string;
  sideAInstitutionName: string;
  sideBInstitutionKey: string;
  sideBInstitutionName: string;
  startsAt: Date | null;
  status: string;
  version: number;
  scoreA: number | null;
  scoreB: number | null;
  outcome: string | null;
  finalizedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewFixture {
  editionId: string;
  eventId: string;
  scheduleId: string | null;
  venueId: string | null;
  fixtureKey: string;
  roundLabel: string;
  matchNumber: number;
  sideAName: string;
  sideBName: string;
  sideAInstitutionKey: string;
  sideAInstitutionName: string;
  sideBInstitutionKey: string;
  sideBInstitutionName: string;
  startsAt: Date | null;
  createdByUserId: string;
}

export type FixtureInsert = { row: FixtureRow } | { conflict: 'fixture_key' | 'round' };

export interface FixtureResultWrite {
  fixtureId: string;
  expectedVersion: number;
  scoreA: number;
  scoreB: number;
  outcome: string | null;
  status: 'in_progress' | 'finalized';
  recordedByUserId: string;
}

export interface FinalizedMatchRow {
  fixtureKey: string;
  finalizedAt: Date;
  sideAKey: string;
  sideAName: string;
  sideBKey: string;
  sideBName: string;
  scoreA: number;
  scoreB: number;
}

export interface StandingWrite {
  institutionKey: string;
  institutionName: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  scoreFor: number;
  scoreAgainst: number;
}

export interface CompetitionUnitOfWork {
  readonly audit: AuditStore;
  editionStatus(editionId: string): Promise<string | null>;
  lockEditionStatus(editionId: string): Promise<string | null>;
  findSport(sportKey: string): Promise<boolean>;
  findEvent(editionId: string, eventId: string): Promise<EventContext | null>;
  lockEvent(eventId: string): Promise<EventContext | null>;
  insertVenue(input: NewVenue): Promise<VenueRow | null>;
  lockVenue(venueId: string): Promise<VenueRow | null>;
  updateVenueStatus(venueId: string, status: string): Promise<VenueRow>;
  insertSchedule(input: NewSchedule): Promise<ScheduleRow | null>;
  lockSchedule(scheduleId: string): Promise<ScheduleRow | null>;
  updateSchedule(input: ScheduleUpdate): Promise<ScheduleRow | null>;
  listSchedules(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<ScheduleRow[]>;
  insertFixture(input: NewFixture): Promise<FixtureInsert>;
  lockFixture(fixtureId: string): Promise<FixtureRow | null>;
  applyFixtureResult(input: FixtureResultWrite): Promise<FixtureRow | null>;
  cancelFixture(fixtureId: string, expectedVersion: number): Promise<FixtureRow | null>;
  listFixtures(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<FixtureRow[]>;
  listFinalized(eventId: string): Promise<FinalizedMatchRow[]>;
  replaceStandings(editionId: string, eventId: string, rows: readonly StandingWrite[]): Promise<void>;
  listEventStandings(eventId: string): Promise<StandingWrite[]>;
  listVisibleStandings(editionId: string, sportKey: string | null): Promise<StandingWrite[]>;
}

@Injectable()
export abstract class CompetitionRepository {
  abstract transaction<T>(work: (unit: CompetitionUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgCompetitionRepository extends CompetitionRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: CompetitionUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgCompetitionUnitOfWork(query)));
  }
}

export class PgCompetitionUnitOfWork implements CompetitionUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.audit = new PgAuditStore(query);
  }

  async editionStatus(editionId: string): Promise<string | null> {
    const result = await this.query<StatusSql>('SELECT status FROM editions WHERE id = $1', [editionId]);
    return result.rows[0]?.status ?? null;
  }

  async lockEditionStatus(editionId: string): Promise<string | null> {
    const result = await this.query<StatusSql>('SELECT status FROM editions WHERE id = $1 FOR SHARE', [editionId]);
    return result.rows[0]?.status ?? null;
  }

  async findSport(sportKey: string): Promise<boolean> {
    const result = await this.query('SELECT sport_key FROM sports WHERE sport_key = $1 AND active', [sportKey]);
    return (result.rowCount ?? 0) > 0;
  }

  async findEvent(editionId: string, eventId: string): Promise<EventContext | null> {
    const result = await this.query<EventSql>(
      `SELECT e.id, e.edition_id, e.event_key, e.status, sp.sport_key, ed.status AS edition_status
       FROM events e
       JOIN sports sp ON sp.id = e.sport_id
       JOIN editions ed ON ed.id = e.edition_id
       WHERE e.id = $1 AND e.edition_id = $2`,
      [eventId, editionId],
    );
    const row = result.rows[0];
    return row ? toEvent(row) : null;
  }

  async lockEvent(eventId: string): Promise<EventContext | null> {
    const result = await this.query<EventSql>(
      `SELECT e.id, e.edition_id, e.event_key, e.status, sp.sport_key, ed.status AS edition_status
       FROM events e
       JOIN sports sp ON sp.id = e.sport_id
       JOIN editions ed ON ed.id = e.edition_id
       WHERE e.id = $1
       FOR UPDATE OF e FOR SHARE OF ed`,
      [eventId],
    );
    const row = result.rows[0];
    return row ? toEvent(row) : null;
  }

  async insertVenue(input: NewVenue): Promise<VenueRow | null> {
    const result = await this.query<VenueSql>(
      `INSERT INTO venues (
         edition_id, parent_venue_id, venue_key, display_name, kind, status, notes, created_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
       ON CONFLICT (edition_id, venue_key) DO NOTHING
       RETURNING id, edition_id, parent_venue_id, venue_key, display_name, kind, status, notes, created_at, updated_at`,
      [input.editionId, input.parentVenueId, input.venueKey, input.displayName, input.kind, input.notes, input.createdByUserId],
    );
    const row = result.rows[0];
    return row ? toVenue(row) : null;
  }

  async lockVenue(venueId: string): Promise<VenueRow | null> {
    const result = await this.query<VenueSql>(
      `SELECT id, edition_id, parent_venue_id, venue_key, display_name, kind, status, notes, created_at, updated_at
       FROM venues WHERE id = $1 FOR UPDATE`,
      [venueId],
    );
    const row = result.rows[0];
    return row ? toVenue(row) : null;
  }

  async updateVenueStatus(venueId: string, status: string): Promise<VenueRow> {
    const result = await this.query<VenueSql>(
      `UPDATE venues SET status = $2, updated_at = now()
       WHERE id = $1
       RETURNING id, edition_id, parent_venue_id, venue_key, display_name, kind, status, notes, created_at, updated_at`,
      [venueId, status],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Venue update did not return a row.');
    return toVenue(row);
  }

  async insertSchedule(input: NewSchedule): Promise<ScheduleRow | null> {
    const result = await this.query<IdSql>(
      `INSERT INTO event_schedules (
         edition_id, event_id, venue_id, schedule_key, title, starts_at, ends_at, status, notes, created_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (edition_id, schedule_key) DO NOTHING
       RETURNING id`,
      [
        input.editionId,
        input.eventId,
        input.venueId,
        input.scheduleKey,
        input.title,
        input.startsAt,
        input.endsAt,
        input.status,
        input.notes,
        input.createdByUserId,
      ],
    );
    const id = result.rows[0]?.id;
    return id ? this.scheduleById(id) : null;
  }

  async lockSchedule(scheduleId: string): Promise<ScheduleRow | null> {
    const owner = await this.query<{ event_id: string }>('SELECT event_id FROM event_schedules WHERE id = $1', [scheduleId]);
    const eventId = owner.rows[0]?.event_id;
    if (!eventId) return null;
    await this.lockEvent(eventId);
    const result = await this.query<ScheduleSql>(
      `SELECT s.id, s.edition_id, s.event_id, s.venue_id, s.schedule_key, s.title, s.starts_at, s.ends_at,
              s.status, s.notes, s.version, s.created_at, s.updated_at, e.event_key, sp.sport_key,
              v.display_name AS venue_name, v.kind AS venue_kind
       FROM event_schedules s
       JOIN events e ON e.id = s.event_id
       JOIN sports sp ON sp.id = e.sport_id
       LEFT JOIN venues v ON v.id = s.venue_id
       WHERE s.id = $1
       FOR UPDATE OF s`,
      [scheduleId],
    );
    const row = result.rows[0];
    return row ? toSchedule(row) : null;
  }

  async updateSchedule(input: ScheduleUpdate): Promise<ScheduleRow | null> {
    const result = await this.query<IdSql>(
      `UPDATE event_schedules
       SET title = $2, starts_at = $3, ends_at = $4, venue_id = $5, notes = $6, status = $7,
           version = version + 1, updated_at = now()
       WHERE id = $1 AND version = $8
       RETURNING id`,
      [input.scheduleId, input.title, input.startsAt, input.endsAt, input.venueId, input.notes, input.status, input.expectedVersion],
    );
    const id = result.rows[0]?.id;
    return id ? this.scheduleById(id) : null;
  }

  async listSchedules(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<ScheduleRow[]> {
    const result = await this.query<ScheduleSql>(
      `SELECT s.id, s.edition_id, s.event_id, s.venue_id, s.schedule_key, s.title, s.starts_at, s.ends_at,
              s.status, s.notes, s.version, s.created_at, s.updated_at, e.event_key, sp.sport_key,
              v.display_name AS venue_name, v.kind AS venue_kind
       FROM event_schedules s
       JOIN events e ON e.id = s.event_id
       JOIN sports sp ON sp.id = e.sport_id
       LEFT JOIN venues v ON v.id = s.venue_id
       WHERE s.edition_id = $1
         AND ($2::uuid IS NULL OR s.event_id = $2)
         AND ($3::boolean = false OR (s.status = 'published' AND e.status IN ('published', 'closed')))
       ORDER BY s.starts_at ASC, s.schedule_key ASC
       LIMIT 500`,
      [editionId, eventId, publishedOnly],
    );
    return result.rows.map(toSchedule);
  }

  async insertFixture(input: NewFixture): Promise<FixtureInsert> {
    const result = await this.query<IdSql>(
      `INSERT INTO fixtures (
         edition_id, event_id, schedule_id, venue_id, fixture_key, round_label, match_number,
         side_a_name, side_b_name, side_a_institution_key, side_a_institution_name,
         side_b_institution_key, side_b_institution_name, starts_at, status, created_by_user_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'scheduled', $15)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        input.editionId,
        input.eventId,
        input.scheduleId,
        input.venueId,
        input.fixtureKey,
        input.roundLabel,
        input.matchNumber,
        input.sideAName,
        input.sideBName,
        input.sideAInstitutionKey,
        input.sideAInstitutionName,
        input.sideBInstitutionKey,
        input.sideBInstitutionName,
        input.startsAt,
        input.createdByUserId,
      ],
    );
    const id = result.rows[0]?.id;
    if (id) return { row: await this.mustFixture(id) };
    const keyTaken = await this.query(
      'SELECT 1 FROM fixtures WHERE edition_id = $1 AND fixture_key = $2',
      [input.editionId, input.fixtureKey],
    );
    return { conflict: (keyTaken.rowCount ?? 0) > 0 ? 'fixture_key' : 'round' };
  }

  async lockFixture(fixtureId: string): Promise<FixtureRow | null> {
    const owner = await this.query<{ event_id: string }>('SELECT event_id FROM fixtures WHERE id = $1', [fixtureId]);
    const eventId = owner.rows[0]?.event_id;
    if (!eventId) return null;
    await this.lockEvent(eventId);
    const result = await this.query<FixtureSql>(
      `SELECT f.id, f.edition_id, f.event_id, f.schedule_id, f.venue_id, f.fixture_key, f.round_label,
              f.match_number, f.side_a_name, f.side_b_name, f.side_a_institution_key, f.side_a_institution_name,
              f.side_b_institution_key, f.side_b_institution_name, f.starts_at, f.status, f.version, f.score_a, f.score_b,
              f.outcome, f.finalized_at, f.created_at, f.updated_at, e.event_key, sp.sport_key
       FROM fixtures f
       JOIN events e ON e.id = f.event_id
       JOIN sports sp ON sp.id = e.sport_id
       WHERE f.id = $1
       FOR UPDATE OF f`,
      [fixtureId],
    );
    const row = result.rows[0];
    return row ? toFixture(row) : null;
  }

  async applyFixtureResult(input: FixtureResultWrite): Promise<FixtureRow | null> {
    const result = await this.query<IdSql>(
      `UPDATE fixtures
       SET score_a = $2, score_b = $3, outcome = $4, status = $5::varchar,
           finalized_at = CASE WHEN $5::text = 'finalized' THEN now() ELSE NULL END,
           recorded_by_user_id = $6, version = version + 1, updated_at = now()
       WHERE id = $1 AND version = $7 AND status IN ('scheduled', 'in_progress')
       RETURNING id`,
      [input.fixtureId, input.scoreA, input.scoreB, input.outcome, input.status, input.recordedByUserId, input.expectedVersion],
    );
    const id = result.rows[0]?.id;
    return id ? this.mustFixture(id) : null;
  }

  async cancelFixture(fixtureId: string, expectedVersion: number): Promise<FixtureRow | null> {
    const result = await this.query<IdSql>(
      `UPDATE fixtures
       SET status = 'cancelled', version = version + 1, updated_at = now()
       WHERE id = $1 AND version = $2 AND status = 'scheduled'
       RETURNING id`,
      [fixtureId, expectedVersion],
    );
    const id = result.rows[0]?.id;
    return id ? this.mustFixture(id) : null;
  }

  async listFixtures(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<FixtureRow[]> {
    const result = await this.query<FixtureSql>(
      `SELECT f.id, f.edition_id, f.event_id, f.schedule_id, f.venue_id, f.fixture_key, f.round_label,
              f.match_number, f.side_a_name, f.side_b_name, f.side_a_institution_key, f.side_a_institution_name,
              f.side_b_institution_key, f.side_b_institution_name, f.starts_at, f.status, f.version, f.score_a, f.score_b,
              f.outcome, f.finalized_at, f.created_at, f.updated_at, e.event_key, sp.sport_key
       FROM fixtures f
       JOIN events e ON e.id = f.event_id
       JOIN sports sp ON sp.id = e.sport_id
       WHERE f.edition_id = $1
         AND ($2::uuid IS NULL OR f.event_id = $2)
         AND ($3::boolean = false OR e.status IN ('published', 'closed'))
       ORDER BY f.starts_at ASC NULLS LAST, f.match_number ASC, f.fixture_key ASC
       LIMIT 500`,
      [editionId, eventId, publishedOnly],
    );
    return result.rows.map(toFixture);
  }

  async listFinalized(eventId: string): Promise<FinalizedMatchRow[]> {
    const result = await this.query<FinalizedSql>(
      `SELECT fixture_key, finalized_at, side_a_institution_key, side_a_institution_name,
              side_b_institution_key, side_b_institution_name, score_a, score_b
       FROM fixtures
       WHERE event_id = $1 AND status = 'finalized'
       ORDER BY finalized_at ASC, fixture_key ASC`,
      [eventId],
    );
    return result.rows.map((row) => {
      if (row.score_a === null || row.score_b === null || row.finalized_at === null) {
        throw new Error('Finalized fixture is missing a score.');
      }
      return {
        fixtureKey: row.fixture_key,
        finalizedAt: row.finalized_at,
        sideAKey: row.side_a_institution_key,
        sideAName: row.side_a_institution_name,
        sideBKey: row.side_b_institution_key,
        sideBName: row.side_b_institution_name,
        scoreA: row.score_a,
        scoreB: row.score_b,
      };
    });
  }

  async replaceStandings(editionId: string, eventId: string, rows: readonly StandingWrite[]): Promise<void> {
    await this.query('DELETE FROM event_standings WHERE event_id = $1', [eventId]);
    if (rows.length === 0) return;
    await this.query(
      `INSERT INTO event_standings (
         edition_id, event_id, institution_key, institution_name,
         played, wins, draws, losses, points, score_for, score_against
       )
       SELECT $1, $2, t.institution_key, t.institution_name, t.played, t.wins, t.draws, t.losses,
              t.points, t.score_for, t.score_against
       FROM unnest(
         $3::text[], $4::text[], $5::int[], $6::int[], $7::int[], $8::int[], $9::int[], $10::int[], $11::int[]
       ) AS t(institution_key, institution_name, played, wins, draws, losses, points, score_for, score_against)`,
      [
        editionId,
        eventId,
        rows.map((row) => row.institutionKey),
        rows.map((row) => row.institutionName),
        rows.map((row) => row.played),
        rows.map((row) => row.wins),
        rows.map((row) => row.draws),
        rows.map((row) => row.losses),
        rows.map((row) => row.points),
        rows.map((row) => row.scoreFor),
        rows.map((row) => row.scoreAgainst),
      ],
    );
  }

  async listEventStandings(eventId: string): Promise<StandingWrite[]> {
    const result = await this.query<StandingSql>(
      `SELECT institution_key, institution_name, played, wins, draws, losses, points, score_for, score_against
       FROM event_standings
       WHERE event_id = $1`,
      [eventId],
    );
    return result.rows.map(toStanding);
  }

  async listVisibleStandings(editionId: string, sportKey: string | null): Promise<StandingWrite[]> {
    const result = await this.query<StandingSql>(
      `SELECT st.institution_key, st.institution_name, st.played, st.wins, st.draws, st.losses,
              st.points, st.score_for, st.score_against
       FROM event_standings st
       JOIN events e ON e.id = st.event_id
       JOIN sports sp ON sp.id = e.sport_id
       WHERE e.edition_id = $1
         AND e.status IN ('published', 'closed')
         AND ($2::text IS NULL OR sp.sport_key = $2)`,
      [editionId, sportKey],
    );
    return result.rows.map(toStanding);
  }

  private async scheduleById(scheduleId: string): Promise<ScheduleRow> {
    const result = await this.query<ScheduleSql>(
      `SELECT s.id, s.edition_id, s.event_id, s.venue_id, s.schedule_key, s.title, s.starts_at, s.ends_at,
              s.status, s.notes, s.version, s.created_at, s.updated_at, e.event_key, sp.sport_key,
              v.display_name AS venue_name, v.kind AS venue_kind
       FROM event_schedules s
       JOIN events e ON e.id = s.event_id
       JOIN sports sp ON sp.id = e.sport_id
       LEFT JOIN venues v ON v.id = s.venue_id
       WHERE s.id = $1`,
      [scheduleId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Schedule insert did not return a row.');
    return toSchedule(row);
  }

  private async mustFixture(fixtureId: string): Promise<FixtureRow> {
    const result = await this.query<FixtureSql>(
      `SELECT f.id, f.edition_id, f.event_id, f.schedule_id, f.venue_id, f.fixture_key, f.round_label,
              f.match_number, f.side_a_name, f.side_b_name, f.side_a_institution_key, f.side_a_institution_name,
              f.side_b_institution_key, f.side_b_institution_name, f.starts_at, f.status, f.version, f.score_a, f.score_b,
              f.outcome, f.finalized_at, f.created_at, f.updated_at, e.event_key, sp.sport_key
       FROM fixtures f
       JOIN events e ON e.id = f.event_id
       JOIN sports sp ON sp.id = e.sport_id
       WHERE f.id = $1`,
      [fixtureId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Fixture insert did not return a row.');
    return toFixture(row);
  }
}

function toEvent(row: EventSql): EventContext {
  return {
    id: row.id,
    editionId: row.edition_id,
    eventKey: row.event_key,
    sportKey: row.sport_key,
    status: row.status,
    editionStatus: row.edition_status,
  };
}

function toVenue(row: VenueSql): VenueRow {
  return {
    id: row.id,
    editionId: row.edition_id,
    parentVenueId: row.parent_venue_id,
    venueKey: row.venue_key,
    displayName: row.display_name,
    kind: row.kind,
    status: row.status,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSchedule(row: ScheduleSql): ScheduleRow {
  return {
    id: row.id,
    editionId: row.edition_id,
    eventId: row.event_id,
    eventKey: row.event_key,
    sportKey: row.sport_key,
    venueId: row.venue_id,
    venueName: row.venue_name,
    venueKind: row.venue_kind,
    scheduleKey: row.schedule_key,
    title: row.title,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    status: row.status,
    notes: row.notes,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toFixture(row: FixtureSql): FixtureRow {
  return {
    id: row.id,
    editionId: row.edition_id,
    eventId: row.event_id,
    eventKey: row.event_key,
    sportKey: row.sport_key,
    scheduleId: row.schedule_id,
    venueId: row.venue_id,
    fixtureKey: row.fixture_key,
    roundLabel: row.round_label,
    matchNumber: row.match_number,
    sideAName: row.side_a_name,
    sideBName: row.side_b_name,
    sideAInstitutionKey: row.side_a_institution_key,
    sideAInstitutionName: row.side_a_institution_name,
    sideBInstitutionKey: row.side_b_institution_key,
    sideBInstitutionName: row.side_b_institution_name,
    startsAt: row.starts_at,
    status: row.status,
    version: row.version,
    scoreA: row.score_a,
    scoreB: row.score_b,
    outcome: row.outcome,
    finalizedAt: row.finalized_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toStanding(row: StandingSql): StandingWrite {
  return {
    institutionKey: row.institution_key,
    institutionName: row.institution_name,
    played: row.played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    points: row.points,
    scoreFor: row.score_for,
    scoreAgainst: row.score_against,
  };
}

interface StatusSql extends QueryResultRow {
  status: string;
}
interface IdSql extends QueryResultRow {
  id: string;
}
interface EventSql extends QueryResultRow {
  id: string;
  edition_id: string;
  event_key: string;
  status: string;
  sport_key: string;
  edition_status: string;
}
interface VenueSql extends QueryResultRow {
  id: string;
  edition_id: string;
  parent_venue_id: string | null;
  venue_key: string;
  display_name: string;
  kind: string;
  status: string;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}
interface ScheduleSql extends QueryResultRow {
  id: string;
  edition_id: string;
  event_id: string;
  venue_id: string | null;
  schedule_key: string;
  title: string;
  starts_at: Date;
  ends_at: Date;
  status: string;
  notes: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  event_key: string;
  sport_key: string;
  venue_name: string | null;
  venue_kind: string | null;
}
interface FixtureSql extends QueryResultRow {
  id: string;
  edition_id: string;
  event_id: string;
  schedule_id: string | null;
  venue_id: string | null;
  fixture_key: string;
  round_label: string;
  match_number: number;
  side_a_name: string;
  side_b_name: string;
  side_a_institution_key: string;
  side_a_institution_name: string;
  side_b_institution_key: string;
  side_b_institution_name: string;
  starts_at: Date | null;
  status: string;
  version: number;
  score_a: number | null;
  score_b: number | null;
  outcome: string | null;
  finalized_at: Date | null;
  created_at: Date;
  updated_at: Date;
  event_key: string;
  sport_key: string;
}
interface FinalizedSql extends QueryResultRow {
  fixture_key: string;
  finalized_at: Date | null;
  side_a_institution_key: string;
  side_a_institution_name: string;
  side_b_institution_key: string;
  side_b_institution_name: string;
  score_a: number | null;
  score_b: number | null;
}
interface StandingSql extends QueryResultRow {
  institution_key: string;
  institution_name: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  score_for: number;
  score_against: number;
}
