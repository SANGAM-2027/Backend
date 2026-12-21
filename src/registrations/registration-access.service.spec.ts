import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import type { Env } from '../config/env.js';
import { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { MemoryRegistrationAccessRepository } from './memory-registration-access.repository.js';
import { updateRegistrationAccessBodySchema } from './registration-access.schemas.js';
import { RegistrationAccessService } from './registration-access.service.js';

const DAY = 86_400_000;

const admin: Actor = {
  userId: randomUUID(),
  roles: [{ key: 'system_administrator', editionId: null }],
  permissions: new Set(['system.manage']),
};

const organizer: Actor = { userId: randomUUID(), roles: [{ key: 'organizer', editionId: null }], permissions: new Set(['edition.manage']) };

function config(enabled = true): ConfigService<Env, true> {
  return { get: (key: keyof Env) => (key === 'PUBLIC_REGISTRATION_ENABLED' ? enabled : undefined) } as unknown as ConfigService<
    Env,
    true
  >;
}

function seedEdition(database: MemoryDatabase, window: 'open' | 'future' = 'open'): string {
  const id = database.seedEdition();
  const edition = database.state.editions.find((row) => row.id === id)!;
  const now = Date.now();
  edition.registrationOpensAt = new Date(window === 'open' ? now - DAY : now + DAY);
  edition.registrationClosesAt = new Date(now + 2 * DAY);
  return id;
}

function setup(enabled = true) {
  const database = new MemoryDatabase();
  const service = new RegistrationAccessService(new MemoryRegistrationAccessRepository(database), config(enabled));
  return { database, service };
}

function openTypes(types: { registrationType: string; open?: boolean; isOpen?: boolean }[]): string[] {
  return types.filter((row) => row.open ?? row.isOpen).map((row) => row.registrationType);
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

describe('RegistrationAccessService.publicStatus', () => {
  it('reports closed with every type shut when no edition is inside its window', async () => {
    const { database, service } = setup();
    expect((await service.publicStatus()).data).toMatchObject({ state: 'closed', registrationOpensAt: null });

    seedEdition(database, 'future');
    const { data } = await service.publicStatus();
    expect(data.state).toBe('closed');
    expect(data.registrationOpensAt).not.toBeNull();
    expect(openTypes(data.types)).toEqual([]);
  });

  it('opens only individual by default, then follows the stored switches', async () => {
    const { database, service } = setup();
    const editionId = seedEdition(database);
    const before = (await service.publicStatus()).data;
    expect(before.state).toBe('open');
    expect(before.types.map((row) => row.registrationType)).toEqual(['individual', 'team', 'escort', 'official', 'volunteer']);
    expect(openTypes(before.types)).toEqual(['individual']);

    await service.update({ actor: admin, editionId, body: { types: { team: true, official: true } }, requestId: 'r' });
    expect(openTypes((await service.publicStatus()).data.types)).toEqual(['individual', 'team', 'official']);
  });

  it('reports unavailable when public registration is off or two editions are open', async () => {
    const disabled = setup(false);
    seedEdition(disabled.database);
    const off = (await disabled.service.publicStatus()).data;
    expect(off.state).toBe('unavailable');
    expect(openTypes(off.types)).toEqual([]);

    const { database, service } = setup();
    seedEdition(database);
    seedEdition(database);
    expect((await service.publicStatus()).data.state).toBe('unavailable');
  });
});

describe('RegistrationAccessService admin', () => {
  it('opens and closes every type at once and audits the change', async () => {
    const { database, service } = setup();
    const editionId = seedEdition(database);

    const opened = await service.update({ actor: admin, editionId, body: { all: true }, requestId: 'r1' });
    expect(opened.data).toMatchObject({ editionId, windowOpen: true, publicRegistrationEnabled: true });
    expect(opened.data.types.every((row) => row.isOpen && !row.isDefault && row.updatedByUserId === admin.userId)).toBe(true);

    const closed = await service.update({ actor: admin, editionId, body: { all: false }, requestId: 'r2' });
    expect(openTypes(closed.data.types)).toEqual([]);

    expect(database.state.audits.map((entry) => [entry.action, entry.changeSummary])).toEqual([
      ['registration_access.updated', { scope: 'all', opened: ['individual', 'team', 'escort', 'official', 'volunteer'], closed: [] }],
      ['registration_access.updated', { scope: 'all', opened: [], closed: ['individual', 'team', 'escort', 'official', 'volunteer'] }],
    ]);
  });

  it('switches one type without touching the others', async () => {
    const { database, service } = setup();
    const editionId = seedEdition(database);

    const initial = await service.read({ actor: admin, editionId });
    expect(initial.data.types.every((row) => row.isDefault)).toBe(true);
    expect(openTypes(initial.data.types)).toEqual(['individual']);

    const updated = await service.update({ actor: admin, editionId, body: { types: { escort: true } }, requestId: 'r' });
    expect(openTypes(updated.data.types)).toEqual(['individual', 'escort']);
    expect(updated.data.types.find((row) => row.registrationType === 'individual')?.isDefault).toBe(true);
    expect(database.state.audits[0]).toMatchObject({ resourceType: 'edition', resourceId: editionId, editionId });
  });

  it('requires system.manage and an existing edition', async () => {
    const { database, service } = setup();
    const editionId = seedEdition(database);
    expect(await problem(service.read({ actor: organizer, editionId }))).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(
      await problem(service.update({ actor: organizer, editionId, body: { all: true }, requestId: 'r' })),
    ).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(await problem(service.read({ actor: admin, editionId: randomUUID() }))).toEqual({ status: 404, code: 'EDITION_NOT_FOUND' });
    expect(database.state.registrationTypeAccess).toEqual([]);
  });
});

describe('updateRegistrationAccessBodySchema', () => {
  it('accepts all or a set of type switches, but not both, nothing, or unknown types', () => {
    expect(updateRegistrationAccessBodySchema.safeParse({ all: true }).success).toBe(true);
    expect(updateRegistrationAccessBodySchema.safeParse({ types: { team: false } }).success).toBe(true);
    for (const body of [{}, { types: {} }, { all: true, types: { team: true } }, { types: { referee: true } }, { all: 'yes' }, { extra: 1 }]) {
      expect(updateRegistrationAccessBodySchema.safeParse(body).success).toBe(false);
    }
  });
});
