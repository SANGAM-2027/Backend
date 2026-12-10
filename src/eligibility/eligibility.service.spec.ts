import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import type { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { SANGAM_ID_PATTERN } from '../registrations/identifiers.js';
import { eligibilityDecisionBodySchema } from './eligibility.schemas.js';
import { EligibilityService } from './eligibility.service.js';
import { MemoryEligibilityRepository } from './memory-eligibility.repository.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

const admin = actor('admin', [{ key: 'system_administrator', editionId: null }]);

function seedEdition(database: MemoryDatabase, startsAt: Date | null = new Date('2026-12-20T03:30:00Z')): string {
  const id = randomUUID();
  database.state.editions.push({
    id,
    editionKey: `e-${id.slice(0, 6)}`,
    displayName: 'Sangam',
    status: 'active',
    timeZone: 'Asia/Kolkata',
    registrationOpensAt: null,
    registrationClosesAt: null,
    startsAt,
    endsAt: null,
    version: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

function seedRegistration(database: MemoryDatabase, editionId: string): { registrationId: string; participantId: string } {
  const participantId = randomUUID();
  const registrationId = randomUUID();
  database.state.participants.push({
    id: participantId,
    sangamId: null,
    sangamIdAssignedAt: null,
    status: 'active',
    displayName: 'Athlete',
    email: null,
  });
  database.state.registrations.push({
    id: registrationId,
    reference: `SANGAM-${registrationId.slice(0, 8)}`,
    editionId,
    participantId,
    registrationType: 'individual',
    status: 'submitted',
    applicantEmail: 'a@example.org',
    submittedAt: new Date(),
  });
  database.state.eligibility.push({
    id: randomUUID(),
    registrationId,
    participantId,
    status: 'pending',
    decidedByUserId: null,
    decidedAt: null,
    reasonCode: null,
  });
  return { registrationId, participantId };
}

function setup() {
  const repository = new MemoryEligibilityRepository();
  const editionId = seedEdition(repository.database);
  const service = new EligibilityService(repository);
  return { repository, service, editionId, database: repository.database };
}

const approve = eligibilityDecisionBodySchema.parse({ decision: 'eligible', expectedStatus: 'pending' });

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

describe('EligibilityService.decide', () => {
  it('assigns SGM-2026-0001, SGM-2026-0002, ... in decision order', async () => {
    const { service, database, editionId } = setup();
    const targets = [seedRegistration(database, editionId), seedRegistration(database, editionId), seedRegistration(database, editionId)];
    const ids: (string | null)[] = [];
    for (const [index, target] of [targets[2]!, targets[0]!, targets[1]!].entries()) {
      const result = await service.decide({ actor: admin, ...target, body: approve, idempotencyKey: `k${index}`, requestId: 'r' });
      expect(result.data).toMatchObject({ ...target, eligibility: 'eligible', qrCredentialStatus: 'not_issued' });
      ids.push(result.data.sangamId);
    }
    expect(ids).toEqual(['SGM-2026-0001', 'SGM-2026-0002', 'SGM-2026-0003']);
    for (const id of ids) expect(id).toMatch(SANGAM_ID_PATTERN);
    expect(database.state.sangamIdCounters).toEqual({ 2026: 3 });
    expect(database.state.foodEntitlements).toHaveLength(0);
    expect(database.state.audits.at(-1)).toMatchObject({
      action: 'eligibility.decided',
      actorRoleKey: 'system_administrator',
      changeSummary: { fromStatus: 'pending', toStatus: 'eligible', sangamIdAssigned: true },
    });
  });

  it('does not consume a number for denials, replays, or failed decisions', async () => {
    const { service, database, editionId } = setup();
    const denied = seedRegistration(database, editionId);
    const first = seedRegistration(database, editionId);
    const second = seedRegistration(database, editionId);

    await service.decide({
      actor: admin,
      ...denied,
      body: eligibilityDecisionBodySchema.parse({ decision: 'denied', expectedStatus: 'pending' }),
      idempotencyKey: 'deny',
      requestId: 'r',
    });
    const a = await service.decide({ actor: admin, ...first, body: approve, idempotencyKey: 'k1', requestId: 'r' });
    const replay = await service.decide({ actor: admin, ...first, body: approve, idempotencyKey: 'k1', requestId: 'r' });
    await problem(
      service.decide({
        actor: admin,
        ...second,
        body: eligibilityDecisionBodySchema.parse({ decision: 'eligible', expectedStatus: 'denied' }),
        idempotencyKey: 'stale',
        requestId: 'r',
      }),
    );
    const b = await service.decide({ actor: admin, ...second, body: approve, idempotencyKey: 'k2', requestId: 'r' });

    expect(a.data.sangamId).toBe('SGM-2026-0001');
    expect(replay).toEqual(a);
    expect(b.data.sangamId).toBe('SGM-2026-0002');
  });

  it('numbers each ID year separately', async () => {
    const { service, database, editionId } = setup();
    const nextYear = seedEdition(database, new Date('2027-12-20T03:30:00Z'));
    const a = await service.decide({ actor: admin, ...seedRegistration(database, editionId), body: approve, idempotencyKey: 'a', requestId: 'r' });
    const b = await service.decide({ actor: admin, ...seedRegistration(database, nextYear), body: approve, idempotencyKey: 'b', requestId: 'r' });
    const c = await service.decide({ actor: admin, ...seedRegistration(database, editionId), body: approve, idempotencyKey: 'c', requestId: 'r' });
    expect([a.data.sangamId, b.data.sangamId, c.data.sangamId]).toEqual(['SGM-2026-0001', 'SGM-2027-0001', 'SGM-2026-0002']);
  });

  it('fails closed when the counter is behind an existing ID and keeps the decision pending', async () => {
    const { service, database, editionId } = setup();
    const holder = seedRegistration(database, editionId);
    database.state.participants.find((row) => row.id === holder.participantId)!.sangamId = 'SGM-2026-0001';
    const target = seedRegistration(database, editionId);
    expect(await problem(service.decide({ actor: admin, ...target, body: approve, idempotencyKey: 'k', requestId: 'r' }))).toMatchObject({
      status: 503,
    });
    expect(database.state.eligibility.find((row) => row.registrationId === target.registrationId)?.status).toBe('pending');
    expect(database.state.sangamIdCounters).toEqual({});
  });

  it('keeps the Sangam ID when a participant is later denied and approved again', async () => {
    const { service, database, editionId } = setup();
    const target = seedRegistration(database, editionId);
    const approved = await service.decide({ actor: admin, ...target, body: approve, idempotencyKey: 'k1', requestId: 'r' });
    const denied = await service.decide({
      actor: admin,
      ...target,
      body: eligibilityDecisionBodySchema.parse({ decision: 'denied', reasonCode: 'age_limit', expectedStatus: 'eligible' }),
      idempotencyKey: 'k2',
      requestId: 'r',
    });
    expect(denied.data).toMatchObject({ eligibility: 'denied', sangamId: approved.data.sangamId });
    const again = await service.decide({
      actor: admin,
      ...target,
      body: eligibilityDecisionBodySchema.parse({ decision: 'eligible', expectedStatus: 'denied' }),
      idempotencyKey: 'k3',
      requestId: 'r',
    });
    expect(again.data.sangamId).toBe(approved.data.sangamId);
    expect(database.state.sangamIdCounters).toEqual({ 2026: 1 });
  });

  it('rejects reused keys, stale statuses, and no-op decisions', async () => {
    const { service, database, editionId } = setup();
    const target = seedRegistration(database, editionId);
    const other = seedRegistration(database, editionId);
    await service.decide({ actor: admin, ...target, body: approve, idempotencyKey: 'k1', requestId: 'r' });
    expect(await problem(service.decide({ actor: admin, ...other, body: approve, idempotencyKey: 'k1', requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(await problem(service.decide({ actor: admin, ...target, body: approve, idempotencyKey: 'k2', requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'STATUS_CONFLICT',
    });
    expect(
      await problem(
        service.decide({
          actor: admin,
          ...target,
          body: eligibilityDecisionBodySchema.parse({ decision: 'eligible', expectedStatus: 'eligible' }),
          idempotencyKey: 'k3',
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 422 });
  });

  it('refuses organizers, volunteers, and participants with 403 before touching data', async () => {
    const { service, database, editionId } = setup();
    const target = seedRegistration(database, editionId);
    const callers = [
      actor('organizer', [{ key: 'organizer', editionId }]),
      actor('volunteer', [{ key: 'volunteer', editionId }]),
      actor('participant', [{ key: 'participant', editionId: null }]),
    ];
    for (const caller of callers) {
      expect(await problem(service.decide({ actor: caller, ...target, body: approve, idempotencyKey: 'k', requestId: 'r' }))).toMatchObject({
        status: 403,
        code: 'FORBIDDEN',
      });
    }
    expect(database.state.eligibility[0]?.status).toBe('pending');
    expect(database.state.idempotency).toHaveLength(0);
  });

  it('returns 404 for a participant that is not on the registration', async () => {
    const { service, database, editionId } = setup();
    const target = seedRegistration(database, editionId);
    expect(
      await problem(
        service.decide({ actor: admin, registrationId: target.registrationId, participantId: randomUUID(), body: approve, idempotencyKey: 'k', requestId: 'r' }),
      ),
    ).toMatchObject({ status: 404 });
  });

  it('uses the decision year when the edition has no start date', async () => {
    const repository = new MemoryEligibilityRepository();
    const editionId = seedEdition(repository.database, null);
    const service = new EligibilityService(repository);
    const result = await service.decide({ actor: admin, ...seedRegistration(repository.database, editionId), body: approve, idempotencyKey: 'k', requestId: 'r' });
    const year = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date());
    expect(result.data.sangamId).toBe(`SGM-${year}-0001`);
  });
});

describe('eligibilityDecisionBodySchema', () => {
  it('rejects unknown fields such as a client-chosen Sangam ID', () => {
    const result = eligibilityDecisionBodySchema.safeParse({ decision: 'eligible', expectedStatus: 'pending', sangamId: 'SGM-2026-0001' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(eligibilityDecisionBodySchema.safeParse({ decision: 'withdrawn', expectedStatus: 'pending' }).success).toBe(false);
    expect(eligibilityDecisionBodySchema.safeParse({ decision: 'denied', expectedStatus: 'pending', reasonCode: 'Bad Code' }).success).toBe(false);
  });
});
