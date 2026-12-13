import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { ApiProblem } from '../http/api-problem.js';
import {
  createMealServiceBodySchema,
  createStationBodySchema,
  issueEntitlementsBodySchema,
  listMealServicesQuerySchema,
  listStationsQuerySchema,
  updateMealServiceBodySchema,
} from './meals.schemas.js';
import { MealsService } from './meals.service.js';
import { MemoryMealsRepository } from './memory-meals.repository.js';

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
  const repository = new MemoryMealsRepository();
  const database = repository.database;
  const editionId = database.seedEdition();
  const organizer = actor(randomUUID(), [{ key: 'organizer', editionId }]);
  return { database, editionId, organizer, service: new MealsService(repository) };
}

const issueBody = (input: unknown) => issueEntitlementsBodySchema.parse(input);

describe('MealsService meal services and stations', () => {
  it('creates a draft service, rejects duplicates, and walks the lifecycle', async () => {
    const { database, editionId, organizer, service } = setup();
    const body = createMealServiceBodySchema.parse({ editionId, serviceKey: 'lunch-day-1', mealPeriod: 'lunch', serviceDate: '2026-12-20' });
    const created = await service.createMealService({ actor: organizer, body, requestId: 'r' });
    expect(created).toMatchObject({ editionId, serviceKey: 'lunch-day-1', serviceDate: '2026-12-20', status: 'draft' });

    expect(await problem(service.createMealService({ actor: organizer, body, requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'SERVICE_KEY_EXISTS',
    });
    expect(
      await problem(service.createMealService({ actor: organizer, body: { ...body, serviceKey: 'other' }, requestId: 'r' })),
    ).toMatchObject({ status: 409, code: 'MEAL_SERVICE_EXISTS' });

    const open = updateMealServiceBodySchema.parse({ status: 'open', expectedStatus: 'draft' });
    expect((await service.updateStatus({ actor: organizer, mealServiceId: created.mealServiceId, body: open, requestId: 'r' })).status).toBe('open');
    expect(await problem(service.updateStatus({ actor: organizer, mealServiceId: created.mealServiceId, body: open, requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'STATUS_CONFLICT',
    });
    const reopen = updateMealServiceBodySchema.parse({ status: 'open', expectedStatus: 'open' });
    expect(await problem(service.updateStatus({ actor: organizer, mealServiceId: created.mealServiceId, body: reopen, requestId: 'r' }))).toMatchObject({
      status: 422,
      code: 'INVALID_STATUS_TRANSITION',
    });
    expect(database.auditActions()).toEqual(['meal_service.created', 'meal_service.status_changed']);
  });

  it('scopes services to the organizer edition and adds unique stations', async () => {
    const { database, editionId, organizer, service } = setup();
    const otherEdition = database.seedEdition();
    const body = createMealServiceBodySchema.parse({ editionId: otherEdition, serviceKey: 'x', mealPeriod: 'dinner', serviceDate: '2026-12-20' });
    expect(await problem(service.createMealService({ actor: organizer, body, requestId: 'r' }))).toMatchObject({ status: 403 });

    const { mealServiceId } = database.seedMealService(editionId, 'draft');
    const station = createStationBodySchema.parse({ stationCode: 'A-1', displayName: 'Counter A' });
    expect(await service.createStation({ actor: organizer, mealServiceId, body: station, requestId: 'r' })).toMatchObject({
      mealServiceId,
      stationCode: 'A-1',
      status: 'active',
    });
    expect(await problem(service.createStation({ actor: organizer, mealServiceId, body: station, requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'STATION_CODE_EXISTS',
    });
    const foreign = database.seedMealService(otherEdition).mealServiceId;
    expect(await problem(service.createStation({ actor: organizer, mealServiceId: foreign, body: station, requestId: 'r' }))).toMatchObject({
      status: 404,
    });
  });

  it('lists the edition services and their stations page by page, scoped to the organizer edition', async () => {
    const { database, editionId, organizer, service } = setup();
    const otherEdition = database.seedEdition();
    const first = database.seedMealService(editionId, 'draft');
    database.seedStation(editionId, first.mealServiceId);
    database.seedMealService(editionId);
    database.seedMealService(otherEdition);

    const page1 = await service.listMealServices({ actor: organizer, query: listMealServicesQuerySchema.parse({ editionId, limit: 1 }) });
    expect(page1.data).toHaveLength(1);
    expect(page1.page).toMatchObject({ limit: 1, hasMore: true });
    const page2 = await service.listMealServices({
      actor: organizer,
      query: listMealServicesQuerySchema.parse({ editionId, limit: 1, cursor: page1.page.nextCursor }),
    });
    expect(page2.page.hasMore).toBe(false);
    const listed = [...page1.data, ...page2.data];
    expect(listed.every((row) => row.editionId === editionId)).toBe(true);
    expect(listed.find((row) => row.mealServiceId === first.mealServiceId)).toMatchObject({ serviceDate: '2026-12-20', status: 'draft' });

    const stations = await service.listStations({
      actor: organizer,
      mealServiceId: first.mealServiceId,
      query: listStationsQuerySchema.parse({}),
    });
    expect(stations.data).toHaveLength(2);
    expect(stations.data[0]).toMatchObject({ mealServiceId: first.mealServiceId, status: 'active' });
    expect(stations.page).toMatchObject({ limit: 25, hasMore: false, nextCursor: null });

    expect(
      await problem(service.listMealServices({ actor: organizer, query: listMealServicesQuerySchema.parse({ editionId: otherEdition }) })),
    ).toMatchObject({ status: 403 });
    const foreign = database.state.mealServices.find((row) => row.editionId === otherEdition)!.id;
    expect(
      await problem(service.listStations({ actor: organizer, mealServiceId: foreign, query: listStationsQuerySchema.parse({}) })),
    ).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const admin = actor(randomUUID(), [{ key: 'system_administrator', editionId: null }]);
    expect(
      await problem(service.listMealServices({ actor: admin, query: listMealServicesQuerySchema.parse({ editionId }) })),
    ).toMatchObject({ status: 403 });
    expect(
      await problem(
        service.listMealServices({ actor: organizer, query: listMealServicesQuerySchema.parse({ editionId, cursor: 'bm90LWEtdXVpZA' }) }),
      ),
    ).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(database.auditActions()).toEqual([]);
  });

  it('validates the list queries', () => {
    expect(listMealServicesQuerySchema.safeParse({}).success).toBe(false);
    expect(listMealServicesQuerySchema.safeParse({ editionId: randomUUID(), limit: '101' }).success).toBe(false);
    expect(listMealServicesQuerySchema.safeParse({ editionId: randomUUID(), status: 'open' }).error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(listStationsQuerySchema.parse({ limit: '5' })).toEqual({ limit: 5 });
    expect(listStationsQuerySchema.safeParse({ editionId: randomUUID() }).success).toBe(false);
  });

  it('validates meal periods, dates, and unknown fields', () => {
    const editionId = randomUUID();
    const base = { editionId, serviceKey: 'lunch', mealPeriod: 'lunch', serviceDate: '2026-12-20' };
    expect(createMealServiceBodySchema.safeParse({ ...base, mealPeriod: 'snack' }).success).toBe(false);
    expect(
      createMealServiceBodySchema.safeParse({ ...base, startsAt: '2026-12-20T13:00:00Z', endsAt: '2026-12-20T12:00:00Z' }).success,
    ).toBe(false);
    expect(createMealServiceBodySchema.safeParse({ ...base, quota: 2 }).error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(updateMealServiceBodySchema.safeParse({ status: 'open', expectedStatus: 'draft', version: 1 }).success).toBe(false);
  });
});

describe('MealsService.issueEntitlements', () => {
  it('issues only to eligible participants and skips pending people and staff accounts', async () => {
    const { database, editionId, organizer, service } = setup();
    const { mealServiceId } = database.seedMealService(editionId, 'draft');
    const eligible = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const pending = database.seedRegistration(editionId);
    const denied = database.seedRegistration(editionId, { eligibility: 'denied' });
    const volunteerUserId = randomUUID();
    database.seedVolunteer(volunteerUserId, editionId);

    const body = issueBody({
      participants: [eligible, pending, denied].map((row) => ({ participantId: row.participantId, quantity: 1 })).concat([
        { participantId: volunteerUserId, quantity: 1 },
        { participantId: organizer.userId, quantity: 1 },
      ]),
    });
    const result = await service.issueEntitlements({ actor: organizer, mealServiceId, body, idempotencyKey: 'k1', requestId: 'r' });
    expect(result.status).toBe(201);
    expect(result.body.data.created).toEqual([{ participantId: eligible.participantId, entitlementIds: [expect.any(String)], status: 'active' }]);
    expect(result.body.data.skipped).toHaveLength(4);
    expect(result.body.data.skipped.every((row) => row.reason === 'not_eligible')).toBe(true);
    expect(database.state.foodEntitlements.map((row) => row.participantId)).toEqual([eligible.participantId]);

    const replay = await service.issueEntitlements({ actor: organizer, mealServiceId, body, idempotencyKey: 'k1', requestId: 'r' });
    expect(replay).toEqual({ status: 200, body: result.body });
    const again = await service.issueEntitlements({ actor: organizer, mealServiceId, body, idempotencyKey: 'k2', requestId: 'r' });
    expect(again.body.data).toMatchObject({ createdCount: 0, skippedCount: 5 });
    expect(again.body.data.skipped).toContainEqual({ participantId: eligible.participantId, reason: 'already_issued' });
    expect(database.state.foodEntitlements).toHaveLength(1);
  });

  it('issues to everyone eligible by rule, optionally filtered by registration type', async () => {
    const { database, editionId, organizer, service } = setup();
    const { mealServiceId } = database.seedMealService(editionId);
    const individual = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const official = database.seedRegistration(editionId, { eligibility: 'eligible', registrationType: 'official' });
    database.seedRegistration(editionId);
    database.seedRegistration(database.seedEdition(), { eligibility: 'eligible' });

    const officials = await service.issueEntitlements({
      actor: organizer,
      mealServiceId,
      body: issueBody({ rule: { allEligible: true, registrationTypes: ['official'] } }),
      idempotencyKey: 'k1',
      requestId: 'r',
    });
    expect(officials.body.data.created.map((row) => row.participantId)).toEqual([official.participantId]);
    const everyone = await service.issueEntitlements({
      actor: organizer,
      mealServiceId,
      body: issueBody({ rule: { allEligible: true } }),
      idempotencyKey: 'k2',
      requestId: 'r',
    });
    expect(everyone.body.data).toMatchObject({ createdCount: 1, skippedCount: 1 });
    expect(everyone.body.data.created[0]?.participantId).toBe(individual.participantId);
  });

  it('enforces quantity one, issuable status, scope, and reused keys', async () => {
    const { database, editionId, organizer, service } = setup();
    const { mealServiceId } = database.seedMealService(editionId);
    const eligible = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const two = issueBody({ participants: [{ participantId: eligible.participantId, quantity: 2 }] });
    expect(await problem(service.issueEntitlements({ actor: organizer, mealServiceId, body: two, idempotencyKey: 'k', requestId: 'r' }))).toMatchObject({
      status: 422,
      code: 'QUANTITY_NOT_ALLOWED',
    });

    const closed = database.seedMealService(editionId, 'closed').mealServiceId;
    const one = issueBody({ participants: [{ participantId: eligible.participantId, quantity: 1 }] });
    expect(
      await problem(service.issueEntitlements({ actor: organizer, mealServiceId: closed, body: one, idempotencyKey: 'k', requestId: 'r' })),
    ).toMatchObject({ status: 422, code: 'SERVICE_NOT_ISSUABLE' });

    await service.issueEntitlements({ actor: organizer, mealServiceId, body: one, idempotencyKey: 'k1', requestId: 'r' });
    const rule = issueBody({ rule: { allEligible: true } });
    expect(await problem(service.issueEntitlements({ actor: organizer, mealServiceId, body: rule, idempotencyKey: 'k1', requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });

    const volunteer = actor('volunteer', [{ key: 'volunteer', editionId }]);
    expect(await problem(service.issueEntitlements({ actor: volunteer, mealServiceId, body: one, idempotencyKey: 'k9', requestId: 'r' }))).toMatchObject({
      status: 403,
    });
    const elsewhere = actor('organizer-2', [{ key: 'organizer', editionId: database.seedEdition() }]);
    expect(await problem(service.issueEntitlements({ actor: elsewhere, mealServiceId, body: one, idempotencyKey: 'k9', requestId: 'r' }))).toMatchObject({
      status: 404,
    });
  });

  it('requires exactly one of participants or rule and rejects unknown fields', () => {
    const participantId = randomUUID();
    expect(issueEntitlementsBodySchema.safeParse({}).success).toBe(false);
    expect(
      issueEntitlementsBodySchema.safeParse({ participants: [{ participantId, quantity: 1 }], rule: { allEligible: true } }).success,
    ).toBe(false);
    expect(
      issueEntitlementsBodySchema.safeParse({ participants: [{ participantId, quantity: 1 }, { participantId, quantity: 1 }] }).success,
    ).toBe(false);
    expect(issueEntitlementsBodySchema.safeParse({ rule: { allEligible: true }, staff: true }).error?.issues[0]?.code).toBe(
      'unrecognized_keys',
    );
  });
});
