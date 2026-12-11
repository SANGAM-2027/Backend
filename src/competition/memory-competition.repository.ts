import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, type MemoryFixture, type MemorySchedule, type MemoryState, type MemoryVenue } from '../database/memory-database.js';
import { PUBLIC_EVENT_STATUSES } from './standings.js';
import {
  CompetitionRepository,
  type CompetitionUnitOfWork,
  type EventContext,
  type FinalizedMatchRow,
  type FixtureInsert,
  type FixtureResultWrite,
  type FixtureRow,
  type NewFixture,
  type NewSchedule,
  type NewVenue,
  type ScheduleRow,
  type ScheduleUpdate,
  type StandingWrite,
  type VenueRow,
} from './competition.repository.js';

const VISIBLE_EVENTS = new Set<string>(PUBLIC_EVENT_STATUSES);
const SCHEDULE_TRANSITIONS: Record<string, readonly string[]> = { draft: ['published', 'cancelled'], published: ['cancelled'] };
const FIXTURE_TRANSITIONS: Record<string, readonly string[]> = {
  scheduled: ['in_progress', 'finalized', 'cancelled'],
  in_progress: ['finalized'],
};

/** In-memory persistence for unit and HTTP tests. Production uses PgCompetitionRepository. */
export class MemoryCompetitionRepository extends CompetitionRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: CompetitionUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryCompetitionUnit(state)));
  }
}

class MemoryCompetitionUnit implements CompetitionUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.audit = new MemoryAuditStore(state);
  }

  async editionStatus(editionId: string): Promise<string | null> {
    return this.state.editions.find((row) => row.id === editionId)?.status ?? null;
  }

  async lockEditionStatus(editionId: string): Promise<string | null> {
    return this.editionStatus(editionId);
  }

  async findSport(sportKey: string): Promise<boolean> {
    return this.state.sports.includes(sportKey);
  }

  async findEvent(editionId: string, eventId: string): Promise<EventContext | null> {
    const event = this.state.events.find((row) => row.id === eventId && row.editionId === editionId);
    return event ? this.toEvent(event.id) : null;
  }

  async lockEvent(eventId: string): Promise<EventContext | null> {
    const event = this.state.events.find((row) => row.id === eventId);
    return event ? this.toEvent(event.id) : null;
  }

  async insertVenue(input: NewVenue): Promise<VenueRow | null> {
    if (this.state.venues.some((row) => row.editionId === input.editionId && row.venueKey === input.venueKey)) return null;
    if (input.kind === 'court') {
      const parent = this.state.venues.find((row) => row.id === input.parentVenueId);
      if (!parent || parent.editionId !== input.editionId || parent.kind !== 'venue') {
        throw Object.assign(new Error('court parent must be a venue in the same edition'), { code: '23514' });
      }
    }
    const now = new Date();
    const row: MemoryVenue = {
      id: randomUUID(),
      editionId: input.editionId,
      parentVenueId: input.parentVenueId,
      venueKey: input.venueKey,
      displayName: input.displayName,
      kind: input.kind,
      status: 'active',
      notes: input.notes,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.state.venues.push(row);
    return toVenue(row);
  }

  async lockVenue(venueId: string): Promise<VenueRow | null> {
    const row = this.state.venues.find((item) => item.id === venueId);
    return row ? toVenue(row) : null;
  }

  async updateVenueStatus(venueId: string, status: string): Promise<VenueRow> {
    const row = this.state.venues.find((item) => item.id === venueId);
    if (!row) throw new Error('Venue update did not return a row.');
    row.status = status;
    row.updatedAt = new Date();
    return toVenue(row);
  }

  async insertSchedule(input: NewSchedule): Promise<ScheduleRow | null> {
    if (this.state.schedules.some((row) => row.editionId === input.editionId && row.scheduleKey === input.scheduleKey)) return null;
    const now = new Date();
    const row: MemorySchedule = {
      id: randomUUID(),
      editionId: input.editionId,
      eventId: input.eventId,
      venueId: input.venueId,
      scheduleKey: input.scheduleKey,
      title: input.title,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      status: input.status,
      notes: input.notes,
      version: 1,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.state.schedules.push(row);
    return this.scheduleRow(row);
  }

  async lockSchedule(scheduleId: string): Promise<ScheduleRow | null> {
    const row = this.state.schedules.find((item) => item.id === scheduleId);
    return row ? this.scheduleRow(row) : null;
  }

  async updateSchedule(input: ScheduleUpdate): Promise<ScheduleRow | null> {
    const row = this.state.schedules.find((item) => item.id === input.scheduleId && item.version === input.expectedVersion);
    if (!row) return null;
    if (input.status !== row.status && !SCHEDULE_TRANSITIONS[row.status]?.includes(input.status)) {
      throw Object.assign(new Error('schedule status cannot move'), { code: '23514' });
    }
    row.title = input.title;
    row.startsAt = input.startsAt;
    row.endsAt = input.endsAt;
    row.venueId = input.venueId;
    row.notes = input.notes;
    row.status = input.status;
    row.version += 1;
    row.updatedAt = new Date();
    return this.scheduleRow(row);
  }

  async listSchedules(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<ScheduleRow[]> {
    return this.state.schedules
      .filter((row) => row.editionId === editionId && (eventId === null || row.eventId === eventId))
      .filter((row) => {
        if (!publishedOnly) return true;
        const event = this.state.events.find((item) => item.id === row.eventId);
        return row.status === 'published' && event !== undefined && VISIBLE_EVENTS.has(event.status);
      })
      .map((row) => this.scheduleRow(row));
  }

  async insertFixture(input: NewFixture): Promise<FixtureInsert> {
    if (this.state.fixtures.some((row) => row.editionId === input.editionId && row.fixtureKey === input.fixtureKey)) {
      return { conflict: 'fixture_key' };
    }
    if (
      this.state.fixtures.some(
        (row) => row.eventId === input.eventId && row.roundLabel === input.roundLabel && row.matchNumber === input.matchNumber,
      )
    ) {
      return { conflict: 'round' };
    }
    const now = new Date();
    const row: MemoryFixture = {
      id: randomUUID(),
      editionId: input.editionId,
      eventId: input.eventId,
      scheduleId: input.scheduleId,
      venueId: input.venueId,
      fixtureKey: input.fixtureKey,
      roundLabel: input.roundLabel,
      matchNumber: input.matchNumber,
      sideAName: input.sideAName,
      sideBName: input.sideBName,
      sideAInstitutionKey: input.sideAInstitutionKey,
      sideAInstitutionName: input.sideAInstitutionName,
      sideBInstitutionKey: input.sideBInstitutionKey,
      sideBInstitutionName: input.sideBInstitutionName,
      startsAt: input.startsAt,
      status: 'scheduled',
      version: 1,
      scoreA: null,
      scoreB: null,
      outcome: null,
      finalizedAt: null,
      recordedByUserId: null,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.state.fixtures.push(row);
    return { row: this.fixtureRow(row) };
  }

  async lockFixture(fixtureId: string): Promise<FixtureRow | null> {
    const row = this.state.fixtures.find((item) => item.id === fixtureId);
    return row ? this.fixtureRow(row) : null;
  }

  async applyFixtureResult(input: FixtureResultWrite): Promise<FixtureRow | null> {
    const row = this.state.fixtures.find(
      (item) => item.id === input.fixtureId && item.version === input.expectedVersion && (item.status === 'scheduled' || item.status === 'in_progress'),
    );
    if (!row) return null;
    if (input.status !== row.status && !FIXTURE_TRANSITIONS[row.status]?.includes(input.status)) {
      throw Object.assign(new Error('fixture status cannot move'), { code: '23514' });
    }
    row.scoreA = input.scoreA;
    row.scoreB = input.scoreB;
    row.outcome = input.outcome;
    row.status = input.status;
    row.finalizedAt = input.status === 'finalized' ? new Date() : null;
    row.recordedByUserId = input.recordedByUserId;
    row.version += 1;
    row.updatedAt = new Date();
    return this.fixtureRow(row);
  }

  async cancelFixture(fixtureId: string, expectedVersion: number): Promise<FixtureRow | null> {
    const row = this.state.fixtures.find((item) => item.id === fixtureId && item.version === expectedVersion && item.status === 'scheduled');
    if (!row) return null;
    row.status = 'cancelled';
    row.version += 1;
    row.updatedAt = new Date();
    return this.fixtureRow(row);
  }

  async listFixtures(editionId: string, eventId: string | null, publishedOnly: boolean): Promise<FixtureRow[]> {
    return this.state.fixtures
      .filter((row) => row.editionId === editionId && (eventId === null || row.eventId === eventId))
      .filter((row) => {
        if (!publishedOnly) return true;
        const event = this.state.events.find((item) => item.id === row.eventId);
        return event !== undefined && VISIBLE_EVENTS.has(event.status);
      })
      .map((row) => this.fixtureRow(row));
  }

  async listFinalized(eventId: string): Promise<FinalizedMatchRow[]> {
    return this.state.fixtures
      .filter((row) => row.eventId === eventId && row.status === 'finalized' && row.finalizedAt && row.scoreA !== null && row.scoreB !== null)
      .map((row) => ({
        fixtureKey: row.fixtureKey,
        finalizedAt: row.finalizedAt!,
        sideAKey: row.sideAInstitutionKey,
        sideAName: row.sideAInstitutionName,
        sideBKey: row.sideBInstitutionKey,
        sideBName: row.sideBInstitutionName,
        scoreA: row.scoreA!,
        scoreB: row.scoreB!,
      }));
  }

  async replaceStandings(editionId: string, eventId: string, rows: readonly StandingWrite[]): Promise<void> {
    this.state.standings = this.state.standings.filter((row) => row.eventId !== eventId);
    for (const row of rows) this.state.standings.push({ editionId, eventId, ...row });
  }

  async listEventStandings(eventId: string): Promise<StandingWrite[]> {
    return this.state.standings.filter((row) => row.eventId === eventId).map(toStanding);
  }

  async listVisibleStandings(editionId: string, sportKey: string | null): Promise<StandingWrite[]> {
    return this.state.standings
      .filter((row) => {
        if (row.editionId !== editionId) return false;
        const event = this.state.events.find((item) => item.id === row.eventId);
        if (!event || !VISIBLE_EVENTS.has(event.status)) return false;
        return sportKey === null || event.sportKey === sportKey;
      })
      .map(toStanding);
  }

  private toEvent(eventId: string): EventContext {
    const event = this.state.events.find((row) => row.id === eventId);
    if (!event) throw new Error('Event disappeared.');
    return {
      id: event.id,
      editionId: event.editionId,
      eventKey: event.key,
      sportKey: event.sportKey,
      status: event.status,
      editionStatus: this.state.editions.find((row) => row.id === event.editionId)?.status ?? 'draft',
    };
  }

  private scheduleRow(row: MemorySchedule): ScheduleRow {
    const event = this.toEvent(row.eventId);
    const venue = row.venueId ? this.state.venues.find((item) => item.id === row.venueId) : undefined;
    return {
      id: row.id,
      editionId: row.editionId,
      eventId: row.eventId,
      eventKey: event.eventKey,
      sportKey: event.sportKey,
      venueId: row.venueId,
      venueName: venue?.displayName ?? null,
      venueKind: venue?.kind ?? null,
      scheduleKey: row.scheduleKey,
      title: row.title,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      status: row.status,
      notes: row.notes,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private fixtureRow(row: MemoryFixture): FixtureRow {
    const event = this.toEvent(row.eventId);
    return {
      id: row.id,
      editionId: row.editionId,
      eventId: row.eventId,
      eventKey: event.eventKey,
      sportKey: event.sportKey,
      scheduleId: row.scheduleId,
      venueId: row.venueId,
      fixtureKey: row.fixtureKey,
      roundLabel: row.roundLabel,
      matchNumber: row.matchNumber,
      sideAName: row.sideAName,
      sideBName: row.sideBName,
      sideAInstitutionKey: row.sideAInstitutionKey,
      sideAInstitutionName: row.sideAInstitutionName,
      sideBInstitutionKey: row.sideBInstitutionKey,
      sideBInstitutionName: row.sideBInstitutionName,
      startsAt: row.startsAt,
      status: row.status,
      version: row.version,
      scoreA: row.scoreA,
      scoreB: row.scoreB,
      outcome: row.outcome,
      finalizedAt: row.finalizedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

function toVenue(row: MemoryVenue): VenueRow {
  return {
    id: row.id,
    editionId: row.editionId,
    parentVenueId: row.parentVenueId,
    venueKey: row.venueKey,
    displayName: row.displayName,
    kind: row.kind,
    status: row.status,
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toStanding(row: StandingWrite): StandingWrite {
  return {
    institutionKey: row.institutionKey,
    institutionName: row.institutionName,
    played: row.played,
    wins: row.wins,
    draws: row.draws,
    losses: row.losses,
    points: row.points,
    scoreFor: row.scoreFor,
    scoreAgainst: row.scoreAgainst,
  };
}
