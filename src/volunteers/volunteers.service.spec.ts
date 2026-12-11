import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { ApiProblem } from '../http/api-problem.js';
import { MemoryVolunteersRepository } from './memory-volunteers.repository.js';
import { createAssignmentBodySchema, listVolunteersQuerySchema, ownAssignmentsQuerySchema } from './volunteers.schemas.js';
import { VolunteersService } from './volunteers.service.js';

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
  const repository = new MemoryVolunteersRepository();
  const database = repository.database;
  const editionId = database.seedEdition();
  const organizer = actor(randomUUID(), [{ key: 'organizer', editionId }]);
  const volunteerUser = randomUUID();
  const volunteerId = database.seedVolunteer(volunteerUser, editionId);
  return { database, editionId, organizer, volunteerUser, volunteerId, service: new VolunteersService(repository) };
}

describe('VolunteersService', () => {
  it('assigns a food station within the edition and lists it for the volunteer', async () => {
    const { database, editionId, organizer, volunteerUser, volunteerId, service } = setup();
    const { mealServiceId, stationId } = database.seedMealService(editionId);
    const body = createAssignmentBodySchema.parse({ editionId, assignmentType: 'food_distribution', mealServiceId, stationId });
    const created = await service.createAssignment({ actor: organizer, volunteerId, body, requestId: 'r' });
    expect(created).toMatchObject({ volunteerId, assignmentType: 'food_distribution', mealServiceId, stationId, assignedByUserId: organizer.userId });
    expect(await problem(service.createAssignment({ actor: organizer, volunteerId, body, requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'ASSIGNMENT_CONFLICT',
    });

    const listed = await service.listVolunteers({ actor: organizer, query: listVolunteersQuerySchema.parse({ editionId }) });
    expect(listed.data).toEqual([{ volunteerId, displayName: `${volunteerUser}@example.org`, status: 'active', activeAssignmentCount: 1 }]);

    const self = actor(volunteerUser, [{ key: 'volunteer', editionId }]);
    const own = await service.listOwnAssignments({ actor: self, query: ownAssignmentsQuerySchema.parse({}) });
    expect(own.data).toEqual([
      expect.objectContaining({
        assignmentType: 'food_distribution',
        mealService: expect.objectContaining({ id: mealServiceId, mealPeriod: 'lunch' }),
        station: { id: stationId, displayName: 'Counter' },
      }),
    ]);
    expect(database.auditActions()).toEqual(['volunteer_assignment.created']);
  });

  it('rejects stations from another service, closed services, and volunteers outside the edition', async () => {
    const { database, editionId, organizer, volunteerId, service } = setup();
    const a = database.seedMealService(editionId);
    const b = database.seedMealService(editionId);
    const crossed = createAssignmentBodySchema.parse({
      editionId,
      assignmentType: 'food_distribution',
      mealServiceId: a.mealServiceId,
      stationId: b.stationId,
    });
    expect(await problem(service.createAssignment({ actor: organizer, volunteerId, body: crossed, requestId: 'r' }))).toMatchObject({
      status: 422,
    });

    const closed = database.seedMealService(editionId, 'closed');
    const late = createAssignmentBodySchema.parse({ editionId, assignmentType: 'food_distribution', ...closed });
    expect(await problem(service.createAssignment({ actor: organizer, volunteerId, body: late, requestId: 'r' }))).toMatchObject({
      status: 422,
    });

    const outsider = database.seedVolunteer(randomUUID(), database.seedEdition());
    const identity = createAssignmentBodySchema.parse({ editionId, assignmentType: 'identity_verify' });
    expect(await problem(service.createAssignment({ actor: organizer, volunteerId: outsider, body: identity, requestId: 'r' }))).toMatchObject({
      status: 404,
    });
    const elsewhere = actor(randomUUID(), [{ key: 'organizer', editionId: database.seedEdition() }]);
    expect(await problem(service.createAssignment({ actor: elsewhere, volunteerId, body: identity, requestId: 'r' }))).toMatchObject({
      status: 403,
    });
  });

  it('requires a volunteer profile for the self view', async () => {
    const { editionId, service } = setup();
    const noProfile = actor(randomUUID(), [{ key: 'volunteer', editionId }]);
    expect(await problem(service.listOwnAssignments({ actor: noProfile, query: ownAssignmentsQuerySchema.parse({}) }))).toMatchObject({
      status: 403,
      code: 'VOLUNTEER_PROFILE_REQUIRED',
    });
  });

  it('validates assignment scope by type and rejects unknown fields and event check-in', () => {
    const editionId = randomUUID();
    const mealServiceId = randomUUID();
    expect(createAssignmentBodySchema.safeParse({ editionId, assignmentType: 'food_distribution', mealServiceId }).success).toBe(false);
    expect(createAssignmentBodySchema.safeParse({ editionId, assignmentType: 'identity_verify', mealServiceId }).success).toBe(false);
    expect(createAssignmentBodySchema.safeParse({ editionId, assignmentType: 'event_checkin' }).success).toBe(false);
    expect(createAssignmentBodySchema.safeParse({ editionId, assignmentType: 'identity_verify', role: 'organizer' }).error?.issues[0]?.code).toBe(
      'unrecognized_keys',
    );
  });
});
