import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { digestSecret } from '../auth/session-token.js';
import type { Env } from '../config/env.js';
import type { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { createInvitationBodySchema } from './invitations.schemas.js';
import { InvitationsService } from './invitations.service.js';
import { MemoryInvitationsRepository } from './memory-invitations.repository.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

const config = {
  get: (key: keyof Env) => (key === 'INVITATION_TTL_SECONDS' ? 3600 : undefined),
} as unknown as ConfigService<Env, true>;

function seedEdition(database: MemoryDatabase, status = 'draft'): string {
  const id = randomUUID();
  database.state.editions.push({
    id,
    editionKey: `e-${id.slice(0, 6)}`,
    displayName: 'Sangam',
    status,
    timeZone: 'UTC',
    registrationOpensAt: null,
    registrationClosesAt: null,
    startsAt: null,
    endsAt: null,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

function setup() {
  const emails: Record<string, string> = { admin: 'admin@example.org', organizer: 'lead@example.org' };
  const repository = new MemoryInvitationsRepository(undefined, { userEmail: (userId) => emails[userId] ?? null });
  const editionId = seedEdition(repository.database);
  const service = new InvitationsService(repository, config);
  return {
    repository,
    service,
    editionId,
    database: repository.database,
    admin: actor('admin', [{ key: 'system_administrator', editionId: null }]),
    organizer: actor('organizer', [{ key: 'organizer', editionId }]),
  };
}

function body(input: Record<string, unknown>) {
  return createInvitationBodySchema.parse(input);
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

describe('InvitationsService.create', () => {
  it('lets the administrator invite an organizer and stores only the token digest', async () => {
    const { service, admin, editionId, database } = setup();
    const before = Date.now();
    const result = await service.create({
      actor: admin,
      body: body({ email: ' Lead@Example.org ', role: 'organizer', editionId }),
      requestId: 'r',
    });

    expect(result.data).toMatchObject({ role: 'organizer', editionId, stationId: null, status: 'pending' });
    expect(result.data.invitationToken.length).toBeGreaterThanOrEqual(32);
    const expires = Date.parse(result.data.expiresAt);
    expect(expires - before).toBeGreaterThanOrEqual(3_600_000 - 1000);
    expect(expires - before).toBeLessThanOrEqual(3_600_000 + 1000);

    const [stored] = database.state.invitations;
    expect(stored).toMatchObject({ emailNormalized: 'lead@example.org', roleKey: 'organizer', createdByUserId: 'admin' });
    expect(stored!.digestHex).toBe(digestSecret(result.data.invitationToken).toString('hex'));
    expect(JSON.stringify(database.state)).not.toContain(result.data.invitationToken);

    const audit = database.state.audits.at(-1)!;
    expect(audit).toMatchObject({
      action: 'invitation.created',
      actorRoleKey: 'system_administrator',
      changeSummary: { roleKey: 'organizer', stationAssigned: false },
    });
    expect(JSON.stringify(audit)).not.toContain('lead@example.org');
  });

  it('lets an organizer invite a volunteer for their edition, with an optional station', async () => {
    const { service, organizer, editionId, database } = setup();
    const stationId = database.seedStation(editionId);
    const result = await service.create({
      actor: organizer,
      body: body({ email: 'scan@example.org', role: 'volunteer', editionId, stationId }),
      requestId: 'r',
    });
    expect(result.data).toMatchObject({ role: 'volunteer', stationId });
    expect(database.state.audits.at(-1)).toMatchObject({ actorRoleKey: 'organizer', changeSummary: { stationAssigned: true } });
  });

  it('enforces who may invite which role', async () => {
    const { service, admin, organizer, editionId } = setup();
    const otherOrganizer = actor('other', [{ key: 'organizer', editionId: randomUUID() }]);
    const volunteer = actor('volunteer', [{ key: 'volunteer', editionId }]);
    const cases = [
      { caller: admin, role: 'volunteer' },
      { caller: organizer, role: 'organizer' },
      { caller: otherOrganizer, role: 'volunteer' },
      { caller: volunteer, role: 'volunteer' },
    ];
    for (const { caller, role } of cases) {
      expect(
        await problem(service.create({ actor: caller, body: body({ email: 'x@example.org', role, editionId }), requestId: 'r' })),
      ).toMatchObject({ status: 403 });
    }
  });

  it('rejects a second pending invitation for the same person, role, and edition', async () => {
    const { service, admin, editionId } = setup();
    const input = body({ email: 'lead@example.org', role: 'organizer', editionId });
    await service.create({ actor: admin, body: input, requestId: 'r' });
    expect(await problem(service.create({ actor: admin, body: input, requestId: 'r' }))).toMatchObject({
      status: 409,
      code: 'INVITATION_PENDING',
    });
  });

  it('rejects self-invitations, closed or unknown editions, and foreign stations', async () => {
    const { service, admin, organizer, editionId, database } = setup();
    expect(
      await problem(service.create({ actor: admin, body: body({ email: 'ADMIN@example.org', role: 'organizer', editionId }), requestId: 'r' })),
    ).toMatchObject({ status: 422 });
    expect(
      await problem(
        service.create({ actor: admin, body: body({ email: 'x@example.org', role: 'organizer', editionId: randomUUID() }), requestId: 'r' }),
      ),
    ).toMatchObject({ status: 404, code: 'EDITION_NOT_FOUND' });

    const closed = seedEdition(database, 'closed');
    expect(
      await problem(service.create({ actor: admin, body: body({ email: 'x@example.org', role: 'organizer', editionId: closed }), requestId: 'r' })),
    ).toMatchObject({ status: 422 });

    const foreignStation = database.seedStation(randomUUID());
    expect(
      await problem(
        service.create({
          actor: organizer,
          body: body({ email: 'x@example.org', role: 'volunteer', editionId, stationId: foreignStation }),
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 422 });
    expect(
      await problem(
        service.create({
          actor: admin,
          body: body({ email: 'x@example.org', role: 'organizer', editionId, stationId: database.seedStation(editionId) }),
          requestId: 'r',
        }),
      ),
    ).toMatchObject({ status: 422 });
    expect(database.state.invitations).toHaveLength(0);
  });
});

describe('createInvitationBodySchema', () => {
  it('rejects unknown fields and roles that cannot be invited', () => {
    const editionId = randomUUID();
    const unknown = createInvitationBodySchema.safeParse({ email: 'a@example.org', role: 'volunteer', editionId, permissions: ['*'] });
    expect(unknown.success).toBe(false);
    expect(unknown.error?.issues[0]?.code).toBe('unrecognized_keys');
    for (const role of ['system_administrator', 'participant']) {
      expect(createInvitationBodySchema.safeParse({ email: 'a@example.org', role, editionId }).success).toBe(false);
    }
  });
});
