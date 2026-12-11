import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { ApiProblem } from '../http/api-problem.js';
import {
  createFixtureBodySchema,
  createScheduleBodySchema,
  createVenueBodySchema,
  recordResultBodySchema,
  updateScheduleBodySchema,
} from './competition.schemas.js';
import { CompetitionService } from './competition.service.js';
import { MemoryCompetitionRepository } from './memory-competition.repository.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

function setup() {
  const repository = new MemoryCompetitionRepository();
  const database = repository.database;
  const editionId = database.seedEdition();
  const eventId = seedEvent(database, editionId, 'athletics', 'athletics', 'published');
  const cricketId = seedEvent(database, editionId, 'cricket', 'cricket', 'published');
  const draftId = seedEvent(database, editionId, 'chess', 'chess', 'draft');
  const organizer = actor(randomUUID(), [{ key: 'organizer', editionId }]);
  return { database, editionId, eventId, cricketId, draftId, organizer, service: new CompetitionService(repository) };
}

function seedEvent(
  database: MemoryCompetitionRepository['database'],
  editionId: string,
  key: string,
  sportKey: string,
  status: string,
): string {
  const id = randomUUID();
  database.state.events.push({
    id,
    editionId,
    sportKey,
    key,
    displayName: key,
    status,
    registrationOpensAt: null,
    registrationClosesAt: null,
    updatedAt: new Date(),
  });
  return id;
}

const window = { startsAt: '2026-12-20T09:00:00+05:30', endsAt: '2026-12-20T11:00:00+05:30' };

describe('CompetitionService schedules, results, and leaderboards', () => {
  it('creates a venue and a published schedule, and hides drafts from the public list', async () => {
    const { editionId, eventId, draftId, organizer, service } = setup();
    const venue = await service.createVenue({
      actor: organizer,
      body: createVenueBodySchema.parse({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' }),
      requestId: 'r',
    });
    const court = await service.createVenue({
      actor: organizer,
      body: createVenueBodySchema.parse({
        editionId,
        venueKey: 'court-1',
        displayName: 'Court 1',
        kind: 'court',
        parentVenueId: venue.venueId,
      }),
      requestId: 'r',
    });
    expect(court).toMatchObject({ kind: 'court', parentVenueId: venue.venueId, status: 'active' });

    const draft = await service.createSchedule({
      actor: organizer,
      eventId,
      body: createScheduleBodySchema.parse({ scheduleKey: 'heat-1', title: 'Heat 1', ...window, venueId: court.venueId }),
      requestId: 'r',
    });
    expect(draft).toMatchObject({ status: 'draft', version: 1, eventKey: 'athletics', venue: { venueId: court.venueId, kind: 'court' } });
    expect(await service.listPublicSchedules({ editionId, eventId: null })).toEqual({ editionId, schedules: [] });

    const published = await service.updateSchedule({
      actor: organizer,
      scheduleId: draft.scheduleId,
      body: updateScheduleBodySchema.parse({ expectedVersion: 1, status: 'published' }),
      requestId: 'r',
    });
    expect(published.version).toBe(2);
    expect((await service.listPublicSchedules({ editionId, eventId })).schedules.map((row) => row.scheduleKey)).toEqual(['heat-1']);
    expect(await problem(service.createSchedule({
      actor: organizer,
      eventId: draftId,
      body: createScheduleBodySchema.parse({ scheduleKey: 'late', title: 'Late', ...window }),
      requestId: 'r',
    }))).toMatchObject({ status: 422, code: 'EVENT_NOT_PUBLISHED' });
    expect(
      await problem(
        service.updateSchedule({
          actor: organizer,
          scheduleId: published.scheduleId,
          body: updateScheduleBodySchema.parse({ expectedVersion: 1, title: 'Stale' }),
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
  });

  it('finalizes results into a deterministic points table and leaves provisional scores off it', async () => {
    const { database, editionId, eventId, cricketId, organizer, service } = setup();
    const first = await service.createFixture({
      actor: organizer,
      eventId,
      body: createFixtureBodySchema.parse({
        fixtureKey: 'ath-1',
        roundLabel: 'Pool',
        matchNumber: 1,
        sideAName: 'City A',
        sideBName: 'River B',
        sideAInstitution: 'City   School',
        sideBInstitution: 'River Club',
      }),
      requestId: 'r',
    });
    const provisional = await service.recordResult({
      actor: organizer,
      fixtureId: first.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: false }),
      requestId: 'r',
    });
    expect(provisional).toMatchObject({ status: 'in_progress', version: 2, standings: null });
    expect((await service.eventLeaderboard({ editionId, eventId })).rankings).toEqual([]);

    expect(
      await problem(
        service.recordResult({
          actor: organizer,
          fixtureId: first.fixtureId,
          body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true }),
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });

    const final = await service.recordResult({
      actor: organizer,
      fixtureId: first.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 2, scoreA: 2, scoreB: 0, finalize: true }),
      requestId: 'r',
    });
    expect(final.standings?.map((row) => [row.rank, row.institutionName, row.points])).toEqual([
      [1, 'City School', 3],
      [2, 'River Club', 0],
    ]);

    const second = await service.createFixture({
      actor: organizer,
      eventId,
      body: createFixtureBodySchema.parse({
        fixtureKey: 'ath-2',
        roundLabel: 'Pool',
        matchNumber: 2,
        sideAName: 'Hill',
        sideBName: 'River',
        sideAInstitution: 'Hill Academy',
        sideBInstitution: 'River Club',
      }),
      requestId: 'r',
    });
    const both = await service.recordResult({
      actor: organizer,
      fixtureId: second.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true }),
      requestId: 'r',
    });
    expect(both.standings?.map((row) => [row.rank, row.institutionName, row.points, row.scoreDifference])).toEqual([
      [1, 'City School', 3, 2],
      [1, 'Hill Academy', 3, 2],
      [3, 'River Club', 0, -4],
    ]);

    const cricket = await service.createFixture({
      actor: organizer,
      eventId: cricketId,
      body: createFixtureBodySchema.parse({
        fixtureKey: 'cri-1',
        roundLabel: 'Final',
        matchNumber: 1,
        sideAName: 'City',
        sideBName: 'Hill',
        sideAInstitution: 'City School',
        sideBInstitution: 'Hill Academy',
      }),
      requestId: 'r',
    });
    await service.recordResult({
      actor: organizer,
      fixtureId: cricket.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 1, scoreB: 0, finalize: true }),
      requestId: 'r',
    });
    expect((await service.sportLeaderboard({ editionId, sportKey: 'athletics' })).rankings.map((row) => [row.institutionName, row.points])).toEqual([
      ['City School', 3],
      ['Hill Academy', 3],
      ['River Club', 0],
    ]);
    expect((await service.editionLeaderboard({ editionId })).rankings.map((row) => [row.rank, row.institutionName, row.points])).toEqual([
      [1, 'City School', 6],
      [2, 'Hill Academy', 3],
      [3, 'River Club', 0],
    ]);
    expect(database.auditActions()).toContain('fixture.result_finalized');
  });

  it('enforces edition scope and rejects a second result after finalize', async () => {
    const { database, editionId, eventId, organizer, service } = setup();
    const otherEdition = database.seedEdition();
    const outsider = actor(randomUUID(), [{ key: 'organizer', editionId: otherEdition }]);
    const volunteer = actor(randomUUID(), [{ key: 'volunteer', editionId }]);
    const administrator = actor(randomUUID(), [{ key: 'system_administrator', editionId: null }]);
    const body = createVenueBodySchema.parse({ editionId, venueKey: 'hall', displayName: 'Hall', kind: 'venue' });
    expect(await problem(service.createVenue({ actor: outsider, body, requestId: 'r' }))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(await problem(service.createVenue({ actor: volunteer, body, requestId: 'r' }))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(await problem(service.createVenue({ actor: administrator, body, requestId: 'r' }))).toMatchObject({ status: 403, code: 'FORBIDDEN' });

    const fixture = await service.createFixture({
      actor: organizer,
      eventId,
      body: createFixtureBodySchema.parse({
        fixtureKey: 'ath-3',
        roundLabel: 'Pool',
        matchNumber: 1,
        sideAName: 'A',
        sideBName: 'B',
        sideAInstitution: 'City School',
        sideBInstitution: 'City School',
      }),
      requestId: 'r',
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(fixture).toBeInstanceOf(ApiProblem);
    expect((fixture as ApiProblem).problem.code).toBe('SAME_INSTITUTION');

    const created = await service.createFixture({
      actor: organizer,
      eventId,
      body: createFixtureBodySchema.parse({
        fixtureKey: 'ath-3',
        roundLabel: 'Pool',
        matchNumber: 1,
        sideAName: 'A',
        sideBName: 'B',
        sideAInstitution: 'City School',
        sideBInstitution: 'River Club',
      }),
      requestId: 'r',
    });
    await service.recordResult({
      actor: organizer,
      fixtureId: created.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 1, scoreB: 1, finalize: true }),
      requestId: 'r',
    });
    expect(
      await problem(
        service.recordResult({
          actor: organizer,
          fixtureId: created.fixtureId,
          body: recordResultBodySchema.parse({ expectedVersion: 2, scoreA: 2, scoreB: 1, finalize: true }),
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'ALREADY_FINALIZED' });
    expect(await problem(service.recordResult({
      actor: outsider,
      fixtureId: created.fixtureId,
      body: recordResultBodySchema.parse({ expectedVersion: 2, scoreA: 2, scoreB: 1, finalize: true }),
      requestId: 'r',
    }))).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect((await service.eventLeaderboard({ editionId, eventId })).rankings.map((row) => row.points)).toEqual([1, 1]);
  });
});
