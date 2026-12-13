import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { ApiProblem } from '../http/api-problem.js';
import { createEditionBodySchema, listPublicEventsQuerySchema, updateEditionBodySchema } from './editions.schemas.js';
import { EditionsService } from './editions.service.js';
import { EVENT_CATALOG } from './event-catalog.js';
import { MemoryEditionsRepository } from './memory-editions.repository.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

const admin = actor('admin', [{ key: 'system_administrator', editionId: null }]);
const createBody = createEditionBodySchema.parse({
  editionKey: '2026',
  displayName: 'Sangam 2026',
  timeZone: 'Asia/Kolkata',
  startsAt: '2026-12-20T09:00:00+05:30',
  endsAt: '2026-12-21T18:00:00+05:30',
});

async function setup() {
  const repository = new MemoryEditionsRepository();
  const service = new EditionsService(repository);
  const created = await service.createEdition({ actor: admin, body: createBody, idempotencyKey: 'create-1', requestId: 'r' });
  const editionId = created.body.data.id;
  const organizer = actor('organizer', [{ key: 'organizer', editionId }]);
  return { repository, service, created, editionId, organizer };
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

describe('EditionsService.createEdition', () => {
  it('creates a draft edition with the eight catalog events as drafts', async () => {
    const { created, repository } = await setup();
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ editionKey: '2026', status: 'draft', version: 1, registrationOpensAt: null });
    expect(created.body.data.events.map((event) => event.key).sort()).toEqual(EVENT_CATALOG.map((event) => event.key).sort());
    expect(created.body.data.events.every((event) => event.status === 'draft')).toBe(true);
    expect(created.body.data.events.find((event) => event.key === 'blind-chess')?.sportKey).toBe('chess');
    expect(repository.database.auditActions()).toEqual(['edition.created']);
  });

  it('replays the same key and rejects a reused key with a different body', async () => {
    const { service, created, repository } = await setup();
    const replay = await service.createEdition({ actor: admin, body: createBody, idempotencyKey: 'create-1', requestId: 'r' });
    expect(replay).toEqual({ status: 200, body: created.body });
    expect(repository.database.state.editions).toHaveLength(1);

    const reused = await problem(
      service.createEdition({ actor: admin, body: { ...createBody, displayName: 'Other' }, idempotencyKey: 'create-1', requestId: 'r' }),
    );
    expect(reused.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(reused.status).toBe(409);
  });

  it('rejects a duplicate edition key and rolls back', async () => {
    const { service, repository } = await setup();
    const duplicate = await problem(service.createEdition({ actor: admin, body: createBody, idempotencyKey: 'create-2', requestId: 'r' }));
    expect(duplicate.code).toBe('EDITION_KEY_EXISTS');
    expect(repository.database.state.events).toHaveLength(EVENT_CATALOG.length);
  });

  it('fails closed when the sports catalog is not seeded', async () => {
    const repository = new MemoryEditionsRepository();
    repository.database.state.sports = ['athletics'];
    const failure = await problem(
      new EditionsService(repository).createEdition({ actor: admin, body: createBody, idempotencyKey: 'k', requestId: 'r' }),
    );
    expect(failure.status).toBe(503);
    expect(repository.database.state.editions).toHaveLength(0);
  });

  it('is limited to system administrators', async () => {
    const { service, organizer } = await setup();
    const denied = await problem(service.createEdition({ actor: organizer, body: createBody, idempotencyKey: 'x', requestId: 'r' }));
    expect(denied.status).toBe(403);
  });
});

describe('EditionsService.updateEdition', () => {
  const window = {
    registrationOpensAt: '2026-01-01T00:00:00Z',
    registrationClosesAt: '2026-12-31T00:00:00Z',
  };

  it('opens registration once the window is set and bumps the version', async () => {
    const { service, editionId, organizer, repository } = await setup();
    const opened = await service.updateEdition({
      actor: organizer,
      editionId,
      body: updateEditionBodySchema.parse({ status: 'active', ...window, version: 1 }),
      requestId: 'r',
    });
    expect(opened).toMatchObject({ status: 'active', version: 2, registrationClosesAt: '2026-12-31T00:00:00.000Z' });
    expect(repository.database.state.audits.at(-1)?.changeSummary).toMatchObject({
      changedFields: ['status', 'registrationOpensAt', 'registrationClosesAt'],
      fromStatus: 'draft',
      toStatus: 'active',
    });
  });

  it('requires both window bounds to activate', async () => {
    const { service, editionId, organizer } = await setup();
    const failure = await problem(
      service.updateEdition({ actor: organizer, editionId, body: updateEditionBodySchema.parse({ status: 'active', version: 1 }), requestId: 'r' }),
    );
    expect(failure.status).toBe(422);
    expect(failure.code).toBe('DOMAIN_RULE_VIOLATION');
  });

  it('rejects stale versions, invalid moves, and edits after closing', async () => {
    const { service, editionId, organizer } = await setup();
    const stale = await problem(
      service.updateEdition({ actor: organizer, editionId, body: updateEditionBodySchema.parse({ ...window, version: 9 }), requestId: 'r' }),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');

    const skip = await problem(
      service.updateEdition({ actor: organizer, editionId, body: updateEditionBodySchema.parse({ status: 'closed', version: 1 }), requestId: 'r' }),
    );
    expect(skip.code).toBe('INVALID_STATUS_TRANSITION');

    await service.updateEdition({
      actor: organizer,
      editionId,
      body: updateEditionBodySchema.parse({ status: 'active', ...window, version: 1 }),
      requestId: 'r',
    });
    await service.updateEdition({ actor: organizer, editionId, body: updateEditionBodySchema.parse({ status: 'closed', version: 2 }), requestId: 'r' });
    const afterClose = await problem(
      service.updateEdition({ actor: organizer, editionId, body: updateEditionBodySchema.parse({ ...window, version: 3 }), requestId: 'r' }),
    );
    expect(afterClose.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('denies administrators and organizers of other editions before reading', async () => {
    const { service, editionId } = await setup();
    const elsewhere = actor('other', [{ key: 'organizer', editionId: '00000000-0000-4000-8000-000000000999' }]);
    for (const caller of [admin, elsewhere]) {
      const denied = await problem(
        service.updateEdition({ actor: caller, editionId, body: updateEditionBodySchema.parse({ ...window, version: 1 }), requestId: 'r' }),
      );
      expect(denied.status).toBe(403);
    }
  });
});

describe('EditionsService.updateEventStatus', () => {
  it('publishes a draft event and enforces the expected status', async () => {
    const { service, created, organizer } = await setup();
    const event = created.body.data.events.find((item) => item.key === 'athletics')!;
    const published = await service.updateEventStatus({
      actor: organizer,
      eventId: event.id,
      body: { status: 'published', expectedStatus: 'draft' },
      requestId: 'r',
    });
    expect(published.status).toBe('published');

    const conflict = await problem(
      service.updateEventStatus({ actor: organizer, eventId: event.id, body: { status: 'closed', expectedStatus: 'draft' }, requestId: 'r' }),
    );
    expect(conflict.code).toBe('STATUS_CONFLICT');
  });

  it('keeps cancelled events final', async () => {
    const { service, created, organizer } = await setup();
    const event = created.body.data.events[0]!;
    await service.updateEventStatus({ actor: organizer, eventId: event.id, body: { status: 'cancelled', expectedStatus: 'draft' }, requestId: 'r' });
    const reopen = await problem(
      service.updateEventStatus({ actor: organizer, eventId: event.id, body: { status: 'published', expectedStatus: 'cancelled' }, requestId: 'r' }),
    );
    expect(reopen.code).toBe('INVALID_STATUS_TRANSITION');
  });

  it('returns 404 for unknown events and 403 outside the organizer edition', async () => {
    const { service, created } = await setup();
    const missing = await problem(
      service.updateEventStatus({
        actor: admin,
        eventId: '00000000-0000-4000-8000-000000000123',
        body: { status: 'published', expectedStatus: 'draft' },
        requestId: 'r',
      }),
    );
    expect(missing.status).toBe(404);
    const denied = await problem(
      service.updateEventStatus({
        actor: admin,
        eventId: created.body.data.events[0]!.id,
        body: { status: 'published', expectedStatus: 'draft' },
        requestId: 'r',
      }),
    );
    expect(denied.status).toBe(403);
  });
});

describe('EditionsService.listPublicEvents', () => {
  it('lists only published events, and hides draft or unknown editions', async () => {
    const { service, repository, created, editionId, organizer } = await setup();
    const query = (input: Record<string, unknown>) => listPublicEventsQuerySchema.parse({ editionId, ...input });
    expect(await problem(service.listPublicEvents({ query: query({}) }))).toEqual({ status: 404, code: 'EDITION_NOT_FOUND' });

    repository.database.state.editions[0]!.status = 'active';
    expect((await service.listPublicEvents({ query: query({}) })).data).toEqual([]);

    for (const key of ['badminton', 'chess']) {
      const event = created.body.data.events.find((item) => item.key === key)!;
      await service.updateEventStatus({
        actor: organizer,
        eventId: event.id,
        body: { status: 'published', expectedStatus: 'draft' },
        requestId: 'r',
      });
    }
    const first = await service.listPublicEvents({ query: query({ limit: 1 }) });
    expect(first.page).toMatchObject({ limit: 1, hasMore: true });
    const second = await service.listPublicEvents({ query: query({ limit: 1, cursor: first.page.nextCursor }) });
    expect(second.page.hasMore).toBe(false);
    const listed = [...first.data, ...second.data];
    expect(listed.map((event) => event.key).sort()).toEqual(['badminton', 'chess']);
    expect(listed[0]).not.toHaveProperty('status');
    expect(listed.find((event) => event.key === 'badminton')).toMatchObject({ editionId, sportKey: 'badminton', displayName: 'Badminton' });

    expect(await problem(service.listPublicEvents({ query: query({ editionId: '00000000-0000-4000-8000-000000000000' }) }))).toEqual({
      status: 404,
      code: 'EDITION_NOT_FOUND',
    });
    expect(listPublicEventsQuerySchema.safeParse({ editionId, status: 'draft' }).error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(listPublicEventsQuerySchema.safeParse({}).success).toBe(false);
  });
});

describe('edition schemas', () => {
  it('reject unknown fields and invalid values', () => {
    const unknown = createEditionBodySchema.safeParse({ editionKey: '2026', displayName: 'S', timeZone: 'UTC', year: 2026 });
    expect(unknown.success).toBe(false);
    expect(unknown.error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(createEditionBodySchema.safeParse({ editionKey: 'A B', displayName: 'S', timeZone: 'UTC' }).success).toBe(false);
    expect(createEditionBodySchema.safeParse({ editionKey: '2026', displayName: 'S', timeZone: 'Mars/Base' }).success).toBe(false);
    expect(updateEditionBodySchema.safeParse({ version: 1 }).success).toBe(false);
    expect(updateEditionBodySchema.safeParse({ status: 'draft', version: 1 }).success).toBe(false);
  });
});
