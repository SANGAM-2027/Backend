import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { ApiProblem } from '../http/api-problem.js';
import { createAnnouncementBodySchema, updateAnnouncementBodySchema } from './announcements.schemas.js';
import { announcementStatus, AnnouncementsService } from './announcements.service.js';
import { MemoryAnnouncementsRepository } from './memory-announcements.repository.js';

const HOUR = 3_600_000;

function actor(userId: string, key: RoleKey): Actor {
  return { userId, roles: [{ key, editionId: null }], permissions: new Set(permissionsFor(key)) };
}

function setup() {
  const repository = new MemoryAnnouncementsRepository();
  return {
    repository,
    database: repository.database,
    service: new AnnouncementsService(repository),
    admin: actor('admin', 'system_administrator'),
  };
}

function seed(
  repository: MemoryAnnouncementsRepository,
  input: { message: string; isActive?: boolean; expiresAt?: Date | null; createdAt: Date },
): string {
  const id = randomUUID();
  repository.database.state.announcements.push({
    id,
    message: input.message,
    isActive: input.isActive ?? true,
    expiresAt: input.expiresAt ?? null,
    createdByUserId: 'admin',
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  });
  return id;
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiProblem) return { status: error.getStatus(), code: error.problem.code };
    throw error;
  }
  throw new Error('expected an ApiProblem');
}

describe('AnnouncementsService.listActive', () => {
  it('returns only switched-on, unexpired announcements, newest first, without admin fields', async () => {
    const { repository, service } = setup();
    const now = Date.now();
    seed(repository, { message: 'old', createdAt: new Date(now - 3 * HOUR) });
    seed(repository, { message: 'off', isActive: false, createdAt: new Date(now - HOUR) });
    seed(repository, { message: 'expired', expiresAt: new Date(now - 1000), createdAt: new Date(now - HOUR) });
    seed(repository, { message: 'later', expiresAt: new Date(now + HOUR), createdAt: new Date(now - 2 * HOUR) });
    seed(repository, { message: 'new', createdAt: new Date(now - 1000) });

    const { data } = await service.listActive();
    expect(data.map((row) => row.message)).toEqual(['new', 'later', 'old']);
    expect(Object.keys(data[0]!).sort()).toEqual(['createdAt', 'expiresAt', 'id', 'message']);
  });

  it('caps the marquee at ten announcements', async () => {
    const { repository, service } = setup();
    for (let index = 0; index < 12; index += 1) {
      seed(repository, { message: `m${index}`, createdAt: new Date(Date.now() - index * 1000) });
    }
    expect((await service.listActive()).data).toHaveLength(10);
  });
});

describe('AnnouncementsService administration', () => {
  it('creates an active announcement, records the author, and audits without the message text', async () => {
    const { service, admin, database } = setup();
    const { data } = await service.create({
      actor: admin,
      body: createAnnouncementBodySchema.parse({ message: ' Gates open at 8 am ' }),
      requestId: 'req_test0001',
    });
    expect(data).toMatchObject({ message: 'Gates open at 8 am', isActive: true, status: 'active', expiresAt: null, createdByUserId: 'admin' });
    expect(database.state.audits).toEqual([
      expect.objectContaining({
        action: 'announcement.created',
        actorRoleKey: 'system_administrator',
        resourceId: data.id,
        changeSummary: { isActive: true, hasExpiry: false, messageLength: 18 },
      }),
    ]);
    expect(JSON.stringify(database.state.audits)).not.toContain('Gates open');
  });

  it('rejects an expiry that is not in the future', async () => {
    const { service, admin, database } = setup();
    const body = createAnnouncementBodySchema.parse({ message: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await problem(service.create({ actor: admin, body, requestId: 'r' }))).toEqual({
      status: 422,
      code: 'DOMAIN_RULE_VIOLATION',
    });
    expect(database.state.announcements).toHaveLength(0);
  });

  it('lists every announcement with its status for the administrator', async () => {
    const { repository, service, admin } = setup();
    const now = Date.now();
    seed(repository, { message: 'on', createdAt: new Date(now - 1000) });
    seed(repository, { message: 'off', isActive: false, createdAt: new Date(now - 2000) });
    seed(repository, { message: 'gone', expiresAt: new Date(now - 1000), createdAt: new Date(now - 3000) });
    const { data } = await service.listAll({ actor: admin });
    expect(data.map((row) => [row.message, row.status])).toEqual([
      ['on', 'active'],
      ['off', 'inactive'],
      ['gone', 'expired'],
    ]);
  });

  it('toggles, edits, and clears the expiry, auditing only the changed field names', async () => {
    const { repository, service, admin, database } = setup();
    const id = seed(repository, { message: 'a', expiresAt: new Date(Date.now() + HOUR), createdAt: new Date() });

    const off = await service.update({ actor: admin, announcementId: id, body: updateAnnouncementBodySchema.parse({ isActive: false }), requestId: 'r' });
    expect(off.data).toMatchObject({ isActive: false, status: 'inactive', message: 'a' });

    const edited = await service.update({
      actor: admin,
      announcementId: id,
      body: updateAnnouncementBodySchema.parse({ message: 'b', isActive: true, expiresAt: null }),
      requestId: 'r',
    });
    expect(edited.data).toMatchObject({ isActive: true, status: 'active', message: 'b', expiresAt: null });
    expect(database.state.audits.map((entry) => entry.changeSummary)).toEqual([
      { fields: ['isActive'], isActive: false, hasExpiry: true },
      { fields: ['message', 'isActive', 'expiresAt'], isActive: true, hasExpiry: false },
    ]);
  });

  it('deletes an announcement and returns 404 for unknown ids', async () => {
    const { repository, service, admin, database } = setup();
    const id = seed(repository, { message: 'a', createdAt: new Date() });
    await service.delete({ actor: admin, announcementId: id, requestId: 'r' });
    expect(database.state.announcements).toHaveLength(0);
    expect(database.auditActions()).toEqual(['announcement.deleted']);

    expect(await problem(service.delete({ actor: admin, announcementId: id, requestId: 'r' }))).toEqual({
      status: 404,
      code: 'ANNOUNCEMENT_NOT_FOUND',
    });
    expect(
      await problem(service.update({ actor: admin, announcementId: id, body: { isActive: true }, requestId: 'r' })),
    ).toEqual({ status: 404, code: 'ANNOUNCEMENT_NOT_FOUND' });
  });

  it('refuses organizers, volunteers, and participants', async () => {
    const { service, database } = setup();
    for (const key of ['organizer', 'volunteer', 'participant'] as const) {
      const someone = actor(key, key);
      expect(await problem(service.listAll({ actor: someone }))).toEqual({ status: 403, code: 'FORBIDDEN' });
      expect(
        await problem(service.create({ actor: someone, body: createAnnouncementBodySchema.parse({ message: 'x' }), requestId: 'r' })),
      ).toEqual({ status: 403, code: 'FORBIDDEN' });
    }
    expect(database.state.announcements).toHaveLength(0);
  });
});

describe('announcementStatus', () => {
  it('reports expired before inactive', () => {
    const now = new Date();
    expect(announcementStatus({ isActive: false, expiresAt: new Date(now.getTime() - 1) }, now)).toBe('expired');
    expect(announcementStatus({ isActive: true, expiresAt: now }, now)).toBe('expired');
    expect(announcementStatus({ isActive: false, expiresAt: null }, now)).toBe('inactive');
    expect(announcementStatus({ isActive: true, expiresAt: new Date(now.getTime() + 1) }, now)).toBe('active');
  });
});
