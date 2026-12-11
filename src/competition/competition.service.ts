import { Injectable } from '@nestjs/common';
import type { AuditSummary } from '../audit/audit.store.js';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import type {
  CancelFixtureBody,
  CreateFixtureBody,
  CreateScheduleBody,
  CreateVenueBody,
  RecordResultBody,
  UpdateScheduleBody,
  UpdateVenueBody,
} from './competition.schemas.js';
import {
  CompetitionRepository,
  type CompetitionUnitOfWork,
  type EventContext,
  type FixtureRow,
  type ScheduleRow,
  type VenueRow,
} from './competition.repository.js';
import {
  COMPETITION_LIST_LIMIT,
  PUBLIC_EVENT_STATUSES,
  combineStandings,
  compareFixtures,
  compareSchedules,
  institutionKey,
  institutionName,
  outcomeOf,
  rankStandings,
  standingsFromMatches,
  type RankedStanding,
} from './standings.js';

export const SCHEDULE_MANAGE = 'schedule.manage';
export const RESULT_RECORD = 'result.record';

const SCHEDULE_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['published', 'cancelled'],
  published: ['cancelled'],
};
const VISIBLE = new Set<string>(PUBLIC_EVENT_STATUSES);

export interface VenueResponse {
  venueId: string;
  editionId: string;
  parentVenueId: string | null;
  venueKey: string;
  displayName: string;
  kind: string;
  status: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleResponse {
  scheduleId: string;
  editionId: string;
  eventId: string;
  eventKey: string;
  sportKey: string;
  scheduleKey: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  notes: string | null;
  version: number;
  venue: { venueId: string; displayName: string; kind: string } | null;
}

export interface FixtureResponse {
  fixtureId: string;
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
  sideAInstitution: string;
  sideBInstitution: string;
  startsAt: string | null;
  status: string;
  version: number;
  scoreA: number | null;
  scoreB: number | null;
  outcome: string | null;
  finalizedAt: string | null;
}

export interface ResultResponse extends FixtureResponse {
  standings: RankedStanding[] | null;
}

@Injectable()
export class CompetitionService {
  constructor(private readonly repository: CompetitionRepository) {}

  async createVenue(input: { actor: Actor; body: CreateVenueBody; requestId: string }): Promise<VenueResponse> {
    if (!hasEditionPermission(input.actor, SCHEDULE_MANAGE, input.body.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const editionStatus = await unit.lockEditionStatus(input.body.editionId);
        if (editionStatus === null) throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        if (editionStatus === 'closed') throw editionClosed();
        const parentVenueId = input.body.parentVenueId ?? null;
        if (input.body.kind === 'court') {
          const parent = parentVenueId ? await unit.lockVenue(parentVenueId) : null;
          if (!parent || parent.editionId !== input.body.editionId || parent.kind !== 'venue' || parent.status !== 'active') {
            throw new ApiProblem(
              422,
              'PARENT_VENUE_INVALID',
              'Parent venue invalid',
              'A court must belong to an active venue in this edition.',
            );
          }
        }
        const row = await unit.insertVenue({
          editionId: input.body.editionId,
          parentVenueId,
          venueKey: input.body.venueKey,
          displayName: input.body.displayName,
          kind: input.body.kind,
          notes: input.body.notes ?? null,
          createdByUserId: input.actor.userId,
        });
        if (!row) throw new ApiProblem(409, 'VENUE_KEY_EXISTS', 'Venue key taken', 'This edition already uses that venue key.');
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'venue.created', 'venue', row.id, row.editionId, {
          venueKey: row.venueKey,
          kind: row.kind,
        });
        return toVenue(row);
      }),
    );
  }

  async updateVenue(input: { actor: Actor; venueId: string; body: UpdateVenueBody; requestId: string }): Promise<VenueResponse> {
    if (!input.actor.permissions.has(SCHEDULE_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const venue = await unit.lockVenue(input.venueId);
        if (!venue || !hasEditionPermission(input.actor, SCHEDULE_MANAGE, venue.editionId)) {
          throw notFound('NOT_FOUND', 'Not found', 'This venue was not found.');
        }
        const editionStatus = await unit.lockEditionStatus(venue.editionId);
        if (editionStatus === 'closed') throw editionClosed();
        if (venue.status !== input.body.expectedStatus) {
          throw new ApiProblem(409, 'STATUS_CONFLICT', 'Status changed', 'The venue status has changed. Reload and try again.');
        }
        if (venue.status === input.body.status) {
          throw new ApiProblem(422, 'INVALID_STATUS_TRANSITION', 'Status change not allowed', 'The venue is already in that status.');
        }
        const updated = await unit.updateVenueStatus(venue.id, input.body.status);
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'venue.status_changed', 'venue', updated.id, updated.editionId, {
          fromStatus: venue.status,
          toStatus: updated.status,
        });
        return toVenue(updated);
      }),
    );
  }

  async createSchedule(input: { actor: Actor; eventId: string; body: CreateScheduleBody; requestId: string }): Promise<ScheduleResponse> {
    if (!input.actor.permissions.has(SCHEDULE_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const event = await this.requireEvent(unit, input.actor, SCHEDULE_MANAGE, input.eventId, 'create');
        const venue = await this.usableVenue(unit, event.editionId, input.body.venueId ?? null);
        const row = await unit.insertSchedule({
          editionId: event.editionId,
          eventId: event.id,
          venueId: venue?.id ?? null,
          scheduleKey: input.body.scheduleKey,
          title: input.body.title,
          startsAt: input.body.startsAt,
          endsAt: input.body.endsAt,
          status: input.body.status ?? 'draft',
          notes: input.body.notes ?? null,
          createdByUserId: input.actor.userId,
        });
        if (!row) throw new ApiProblem(409, 'SCHEDULE_KEY_EXISTS', 'Schedule key taken', 'This edition already uses that schedule key.');
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'schedule.created', 'event_schedule', row.id, row.editionId, {
          scheduleKey: row.scheduleKey,
          eventId: row.eventId,
          status: row.status,
        });
        return toSchedule(row);
      }),
    );
  }

  async updateSchedule(input: {
    actor: Actor;
    scheduleId: string;
    body: UpdateScheduleBody;
    requestId: string;
  }): Promise<ScheduleResponse> {
    if (!input.actor.permissions.has(SCHEDULE_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const schedule = await unit.lockSchedule(input.scheduleId);
        if (!schedule || !hasEditionPermission(input.actor, SCHEDULE_MANAGE, schedule.editionId)) {
          throw notFound('NOT_FOUND', 'Not found', 'This schedule was not found.');
        }
        await this.requireEvent(unit, input.actor, SCHEDULE_MANAGE, schedule.eventId, 'maintain');
        if (schedule.version !== input.body.expectedVersion) throw versionConflict('schedule');
        if (schedule.status === 'cancelled') {
          throw new ApiProblem(422, 'INVALID_STATUS_TRANSITION', 'Status change not allowed', 'A cancelled schedule cannot be changed.');
        }
        const nextStatus = input.body.status ?? schedule.status;
        if (nextStatus !== schedule.status && !SCHEDULE_TRANSITIONS[schedule.status]?.includes(nextStatus)) {
          throw new ApiProblem(
            422,
            'INVALID_STATUS_TRANSITION',
            'Status change not allowed',
            `A ${schedule.status} schedule cannot become ${nextStatus}.`,
          );
        }
        const startsAt = input.body.startsAt ?? schedule.startsAt;
        const endsAt = input.body.endsAt ?? schedule.endsAt;
        if (startsAt >= endsAt) {
          throw new ApiProblem(422, 'INVALID_SCHEDULE_WINDOW', 'Invalid schedule', 'The schedule must end after it starts.');
        }
        const venue = await this.usableVenue(unit, schedule.editionId, input.body.venueId === undefined ? schedule.venueId : input.body.venueId);
        const updated = await unit.updateSchedule({
          scheduleId: schedule.id,
          expectedVersion: schedule.version,
          title: input.body.title ?? schedule.title,
          startsAt,
          endsAt,
          venueId: venue?.id ?? null,
          notes: input.body.notes === undefined ? schedule.notes : input.body.notes,
          status: nextStatus,
        });
        if (!updated) throw versionConflict('schedule');
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'schedule.updated', 'event_schedule', updated.id, updated.editionId, {
          scheduleKey: updated.scheduleKey,
          fromStatus: schedule.status,
          toStatus: updated.status,
          version: updated.version,
        });
        return toSchedule(updated);
      }),
    );
  }

  async createFixture(input: { actor: Actor; eventId: string; body: CreateFixtureBody; requestId: string }): Promise<FixtureResponse> {
    if (!input.actor.permissions.has(SCHEDULE_MANAGE)) throw forbidden();
    const sideAKey = institutionKey(input.body.sideAInstitution);
    const sideBKey = institutionKey(input.body.sideBInstitution);
    if (sideAKey === sideBKey) {
      throw new ApiProblem(422, 'SAME_INSTITUTION', 'Sides must differ', 'The two sides must be different institutions.');
    }
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const event = await this.requireEvent(unit, input.actor, SCHEDULE_MANAGE, input.eventId, 'create');
        if (input.body.scheduleId) {
          const schedule = await unit.lockSchedule(input.body.scheduleId);
          if (!schedule || schedule.eventId !== event.id) {
            throw new ApiProblem(422, 'SCHEDULE_EVENT_MISMATCH', 'Schedule does not match', 'The schedule must belong to this event.');
          }
          if (schedule.status === 'cancelled') {
            throw new ApiProblem(422, 'SCHEDULE_UNAVAILABLE', 'Schedule cancelled', 'Cancelled schedules cannot take new fixtures.');
          }
        }
        const venue = await this.usableVenue(unit, event.editionId, input.body.venueId ?? null);
        const inserted = await unit.insertFixture({
          editionId: event.editionId,
          eventId: event.id,
          scheduleId: input.body.scheduleId ?? null,
          venueId: venue?.id ?? null,
          fixtureKey: input.body.fixtureKey,
          roundLabel: input.body.roundLabel,
          matchNumber: input.body.matchNumber,
          sideAName: input.body.sideAName,
          sideBName: input.body.sideBName,
          sideAInstitutionKey: sideAKey,
          sideAInstitutionName: institutionName(input.body.sideAInstitution),
          sideBInstitutionKey: sideBKey,
          sideBInstitutionName: institutionName(input.body.sideBInstitution),
          startsAt: input.body.startsAt ?? null,
          createdByUserId: input.actor.userId,
        });
        if ('conflict' in inserted) {
          throw inserted.conflict === 'fixture_key'
            ? new ApiProblem(409, 'FIXTURE_KEY_EXISTS', 'Fixture key taken', 'This edition already uses that fixture key.')
            : new ApiProblem(409, 'FIXTURE_ROUND_TAKEN', 'Match number taken', 'This event already has that match number in the round.');
        }
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'fixture.created', 'fixture', inserted.row.id, inserted.row.editionId, {
          fixtureKey: inserted.row.fixtureKey,
          eventId: inserted.row.eventId,
          roundLabel: inserted.row.roundLabel,
          matchNumber: inserted.row.matchNumber,
        });
        return toFixture(inserted.row);
      }),
    );
  }

  async recordResult(input: { actor: Actor; fixtureId: string; body: RecordResultBody; requestId: string }): Promise<ResultResponse> {
    if (!input.actor.permissions.has(RESULT_RECORD)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const fixture = await this.lockFixture(unit, input.actor, RESULT_RECORD, input.fixtureId);
        await this.requireEvent(unit, input.actor, RESULT_RECORD, fixture.eventId, 'maintain');
        if (fixture.version !== input.body.expectedVersion) throw versionConflict('fixture');
        if (fixture.status === 'finalized') {
          throw new ApiProblem(409, 'ALREADY_FINALIZED', 'Result already final', 'This match result is already final.');
        }
        if (fixture.status === 'cancelled') {
          throw new ApiProblem(422, 'FIXTURE_CANCELLED', 'Fixture cancelled', 'A cancelled fixture cannot take a result.');
        }
        const outcome = input.body.finalize ? outcomeOf(input.body.scoreA, input.body.scoreB) : null;
        const updated = await unit.applyFixtureResult({
          fixtureId: fixture.id,
          expectedVersion: fixture.version,
          scoreA: input.body.scoreA,
          scoreB: input.body.scoreB,
          outcome,
          status: input.body.finalize ? 'finalized' : 'in_progress',
          recordedByUserId: input.actor.userId,
        });
        if (!updated) throw versionConflict('fixture');
        let standings: RankedStanding[] | null = null;
        if (input.body.finalize) {
          const totals = standingsFromMatches(await unit.listFinalized(updated.eventId));
          await unit.replaceStandings(updated.editionId, updated.eventId, totals);
          standings = rankStandings(totals);
        }
        await this.audit(unit, input.actor, RESULT_RECORD, input.requestId, input.body.finalize ? 'fixture.result_finalized' : 'fixture.result_recorded', 'fixture', updated.id, updated.editionId, {
          fixtureKey: updated.fixtureKey,
          scoreA: input.body.scoreA,
          scoreB: input.body.scoreB,
          outcome,
          version: updated.version,
        });
        return { ...toFixture(updated), standings };
      }),
    );
  }

  async cancelFixture(input: { actor: Actor; fixtureId: string; body: CancelFixtureBody; requestId: string }): Promise<FixtureResponse> {
    if (!input.actor.permissions.has(SCHEDULE_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const fixture = await this.lockFixture(unit, input.actor, SCHEDULE_MANAGE, input.fixtureId);
        await this.requireEvent(unit, input.actor, SCHEDULE_MANAGE, fixture.eventId, 'maintain');
        if (fixture.version !== input.body.expectedVersion) throw versionConflict('fixture');
        if (fixture.status !== 'scheduled') {
          throw new ApiProblem(422, 'INVALID_STATUS_TRANSITION', 'Status change not allowed', 'Only a scheduled fixture can be cancelled.');
        }
        const updated = await unit.cancelFixture(fixture.id, fixture.version);
        if (!updated) throw versionConflict('fixture');
        await this.audit(unit, input.actor, SCHEDULE_MANAGE, input.requestId, 'fixture.cancelled', 'fixture', updated.id, updated.editionId, {
          fixtureKey: updated.fixtureKey,
          version: updated.version,
        });
        return toFixture(updated);
      }),
    );
  }

  async listPublicSchedules(input: { editionId: string; eventId: string | null }): Promise<{ editionId: string; schedules: ScheduleResponse[] }> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        await this.requirePublicEdition(unit, input.editionId, input.eventId);
        const rows = await unit.listSchedules(input.editionId, input.eventId, true);
        return { editionId: input.editionId, schedules: this.pageSchedules(rows) };
      }),
    );
  }

  async listOrganizerSchedules(input: {
    actor: Actor;
    editionId: string;
    eventId: string | null;
  }): Promise<{ editionId: string; schedules: ScheduleResponse[] }> {
    if (!hasEditionPermission(input.actor, SCHEDULE_MANAGE, input.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        await this.requireOrganizerEdition(unit, input.editionId, input.eventId);
        const rows = await unit.listSchedules(input.editionId, input.eventId, false);
        return { editionId: input.editionId, schedules: this.pageSchedules(rows) };
      }),
    );
  }

  async listPublicFixtures(input: { editionId: string; eventId: string | null }): Promise<{ editionId: string; fixtures: FixtureResponse[] }> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        await this.requirePublicEdition(unit, input.editionId, input.eventId);
        const rows = await unit.listFixtures(input.editionId, input.eventId, true);
        return { editionId: input.editionId, fixtures: this.pageFixtures(rows) };
      }),
    );
  }

  async listOrganizerFixtures(input: {
    actor: Actor;
    editionId: string;
    eventId: string | null;
  }): Promise<{ editionId: string; fixtures: FixtureResponse[] }> {
    if (!hasEditionPermission(input.actor, SCHEDULE_MANAGE, input.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        await this.requireOrganizerEdition(unit, input.editionId, input.eventId);
        const rows = await unit.listFixtures(input.editionId, input.eventId, false);
        return { editionId: input.editionId, fixtures: this.pageFixtures(rows) };
      }),
    );
  }

  async eventLeaderboard(input: { editionId: string; eventId: string }): Promise<{
    editionId: string;
    eventId: string;
    eventKey: string;
    sportKey: string;
    rankings: RankedStanding[];
  }> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        if ((await unit.editionStatus(input.editionId)) === null) {
          throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        const event = await unit.findEvent(input.editionId, input.eventId);
        if (!event || !VISIBLE.has(event.status)) throw notFound('EVENT_NOT_FOUND', 'Event not found', 'This event was not found.');
        return {
          editionId: input.editionId,
          eventId: event.id,
          eventKey: event.eventKey,
          sportKey: event.sportKey,
          rankings: rankStandings(await unit.listEventStandings(event.id)),
        };
      }),
    );
  }

  async sportLeaderboard(input: { editionId: string; sportKey: string }): Promise<{
    editionId: string;
    sportKey: string;
    rankings: RankedStanding[];
  }> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        if ((await unit.editionStatus(input.editionId)) === null) {
          throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        if (!(await unit.findSport(input.sportKey))) throw notFound('SPORT_NOT_FOUND', 'Sport not found', 'This sport was not found.');
        const rankings = rankStandings(combineStandings(await unit.listVisibleStandings(input.editionId, input.sportKey)));
        return { editionId: input.editionId, sportKey: input.sportKey, rankings };
      }),
    );
  }

  async editionLeaderboard(input: { editionId: string }): Promise<{ editionId: string; rankings: RankedStanding[] }> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        if ((await unit.editionStatus(input.editionId)) === null) {
          throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        return { editionId: input.editionId, rankings: rankStandings(combineStandings(await unit.listVisibleStandings(input.editionId, null))) };
      }),
    );
  }

  private async requireEvent(
    unit: CompetitionUnitOfWork,
    actor: Actor,
    permission: string,
    eventId: string,
    mode: 'create' | 'maintain',
  ): Promise<EventContext> {
    const event = await unit.lockEvent(eventId);
    if (!event || !hasEditionPermission(actor, permission, event.editionId)) {
      throw notFound('NOT_FOUND', 'Not found', 'This event was not found.');
    }
    if (event.editionStatus === 'closed') throw editionClosed();
    const allowed = mode === 'create' ? event.status === 'published' : VISIBLE.has(event.status);
    if (!allowed) {
      throw new ApiProblem(
        422,
        'EVENT_NOT_PUBLISHED',
        'Event is not published',
        mode === 'create'
          ? 'Schedules and fixtures can be added only while the event is published.'
          : 'This event is not open for schedule changes or results.',
      );
    }
    return event;
  }

  private async usableVenue(unit: CompetitionUnitOfWork, editionId: string, venueId: string | null): Promise<VenueRow | null> {
    if (!venueId) return null;
    const venue = await unit.lockVenue(venueId);
    if (!venue || venue.editionId !== editionId) throw notFound('VENUE_NOT_FOUND', 'Venue not found', 'This venue was not found.');
    if (venue.status !== 'active') {
      throw new ApiProblem(422, 'VENUE_UNAVAILABLE', 'Venue unavailable', 'Choose an active venue or court.');
    }
    return venue;
  }

  private async lockFixture(unit: CompetitionUnitOfWork, actor: Actor, permission: string, fixtureId: string): Promise<FixtureRow> {
    const fixture = await unit.lockFixture(fixtureId);
    if (!fixture || !hasEditionPermission(actor, permission, fixture.editionId)) {
      throw notFound('NOT_FOUND', 'Not found', 'This fixture was not found.');
    }
    return fixture;
  }

  private async requirePublicEdition(unit: CompetitionUnitOfWork, editionId: string, eventId: string | null): Promise<void> {
    if ((await unit.editionStatus(editionId)) === null) throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
    if (!eventId) return;
    const event = await unit.findEvent(editionId, eventId);
    if (!event || !VISIBLE.has(event.status)) throw notFound('EVENT_NOT_FOUND', 'Event not found', 'This event was not found.');
  }

  private async requireOrganizerEdition(unit: CompetitionUnitOfWork, editionId: string, eventId: string | null): Promise<void> {
    if ((await unit.editionStatus(editionId)) === null) throw notFound('EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
    if (!eventId) return;
    const event = await unit.findEvent(editionId, eventId);
    if (!event) throw notFound('EVENT_NOT_FOUND', 'Event not found', 'This event was not found.');
  }

  private pageSchedules(rows: ScheduleRow[]): ScheduleResponse[] {
    return [...rows].sort(compareSchedules).slice(0, COMPETITION_LIST_LIMIT).map(toSchedule);
  }

  private pageFixtures(rows: FixtureRow[]): FixtureResponse[] {
    return [...rows].sort(compareFixtures).slice(0, COMPETITION_LIST_LIMIT).map(toFixture);
  }

  private audit(
    unit: CompetitionUnitOfWork,
    actor: Actor,
    permission: string,
    requestId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    editionId: string,
    changeSummary: AuditSummary,
  ): Promise<string> {
    return unit.audit.insert({
      actorUserId: actor.userId,
      actorRoleKey: actingRoleKey(actor, permission),
      action,
      resourceType,
      resourceId,
      editionId,
      requestId,
      changeSummary,
    });
  }
}

function editionClosed(): ApiProblem {
  return new ApiProblem(422, 'EDITION_CLOSED', 'Edition closed', 'This edition is closed.');
}

function versionConflict(resource: 'schedule' | 'fixture'): ApiProblem {
  const noun = resource === 'schedule' ? 'schedule' : 'fixture';
  return new ApiProblem(409, 'VERSION_CONFLICT', 'Version conflict', `This ${noun} has changed. Reload and try again.`);
}

function notFound(code: string, title: string, detail: string): ApiProblem {
  return new ApiProblem(404, code, title, detail);
}

function toVenue(row: VenueRow): VenueResponse {
  return {
    venueId: row.id,
    editionId: row.editionId,
    parentVenueId: row.parentVenueId,
    venueKey: row.venueKey,
    displayName: row.displayName,
    kind: row.kind,
    status: row.status,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSchedule(row: ScheduleRow): ScheduleResponse {
  return {
    scheduleId: row.id,
    editionId: row.editionId,
    eventId: row.eventId,
    eventKey: row.eventKey,
    sportKey: row.sportKey,
    scheduleKey: row.scheduleKey,
    title: row.title,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status,
    notes: row.notes,
    version: row.version,
    venue: row.venueId && row.venueName && row.venueKind ? { venueId: row.venueId, displayName: row.venueName, kind: row.venueKind } : null,
  };
}

function toFixture(row: FixtureRow): FixtureResponse {
  return {
    fixtureId: row.id,
    editionId: row.editionId,
    eventId: row.eventId,
    eventKey: row.eventKey,
    sportKey: row.sportKey,
    scheduleId: row.scheduleId,
    venueId: row.venueId,
    fixtureKey: row.fixtureKey,
    roundLabel: row.roundLabel,
    matchNumber: row.matchNumber,
    sideAName: row.sideAName,
    sideBName: row.sideBName,
    sideAInstitution: row.sideAInstitutionName,
    sideBInstitution: row.sideBInstitutionName,
    startsAt: row.startsAt ? row.startsAt.toISOString() : null,
    status: row.status,
    version: row.version,
    scoreA: row.scoreA,
    scoreB: row.scoreB,
    outcome: row.outcome,
    finalizedAt: row.finalizedAt ? row.finalizedAt.toISOString() : null,
  };
}
