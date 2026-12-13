import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { DEV_QR_SIGNING_SECRET } from '../config/env.js';
import type { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { QrKeyring } from './qr-keyring.js';
import { currentQrQuerySchema, ownSangamIdQuerySchema } from './qr.schemas.js';
import { QrService } from './qr.service.js';
import { MemoryQrRepository } from './memory-qr.repository.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

const admin = actor('admin', [{ key: 'system_administrator', editionId: null }]);
const athlete = actor('athlete-user', [{ key: 'participant', editionId: null }]);
const keyring = QrKeyring.forSecret(DEV_QR_SIGNING_SECRET);

function issue(database: MemoryDatabase, participantId: string, editionId: string): string {
  const id = randomUUID();
  database.state.qrCredentials.push({
    id,
    participantId,
    editionId,
    wrappedKeyHex: keyring.newWrappedKey().toString('hex'),
    issuedAt: new Date(),
    revokedAt: null,
  });
  return id;
}

function setup() {
  const repository = new MemoryQrRepository();
  const database = repository.database;
  return { database, editionId: database.seedEdition(), service: new QrService(repository, keyring) };
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

const query = (input: Record<string, unknown> = {}) => currentQrQuerySchema.parse(input);

describe('QrService.currentCredential', () => {
  it('returns the same static signed token for the linked, eligible participant on every call', async () => {
    const { database, editionId, service } = setup();
    const { participantId } = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0001' });
    database.seedAccountLink(athlete.userId, participantId);
    const credentialId = issue(database, participantId, editionId);

    const first = await service.currentCredential({ actor: athlete, query: query() });
    const second = await service.currentCredential({ actor: athlete, query: query() });
    expect(first.data).toEqual({
      credentialId,
      status: 'active',
      qrPayload: expect.stringMatching(new RegExp(`^v1\\.${credentialId}\\.[A-Za-z0-9_-]{43}$`)),
      issuedAt: expect.any(String),
    });
    expect(second.data).toEqual(first.data);
    const wrapped = Buffer.from(database.state.qrCredentials[0]!.wrappedKeyHex, 'hex');
    expect(keyring.check(keyring.parse(first.data.qrPayload)!, wrapped)).toBe('valid');
    // The token is recomputed from the wrapped key, never persisted.
    expect(JSON.stringify(database.state)).not.toContain(first.data.qrPayload);
  });

  it('returns a different token once the credential is reissued', async () => {
    const { database, editionId, service } = setup();
    const { participantId } = database.seedRegistration(editionId, { eligibility: 'eligible' });
    database.seedAccountLink(athlete.userId, participantId);
    issue(database, participantId, editionId);
    const before = await service.currentCredential({ actor: athlete, query: query() });

    database.state.qrCredentials[0]!.revokedAt = new Date();
    const replacement = issue(database, participantId, editionId);
    const after = await service.currentCredential({ actor: athlete, query: query() });
    expect(after.data.credentialId).toBe(replacement);
    expect(after.data.qrPayload).not.toBe(before.data.qrPayload);
  });

  it('refuses unlinked accounts, other people, and participants who are not eligible', async () => {
    const { database, editionId, service } = setup();
    expect(await problem(service.currentCredential({ actor: athlete, query: query() }))).toMatchObject({
      status: 403,
      code: 'PARTICIPANT_LINK_REQUIRED',
    });

    const pending = database.seedRegistration(editionId);
    database.seedAccountLink(athlete.userId, pending.participantId);
    expect(await problem(service.currentCredential({ actor: athlete, query: query() }))).toMatchObject({ status: 403, code: 'NOT_ELIGIBLE' });

    const stranger = database.seedRegistration(editionId, { eligibility: 'eligible' });
    issue(database, stranger.participantId, editionId);
    expect(
      await problem(service.currentCredential({ actor: athlete, query: query({ participantId: stranger.participantId }) })),
    ).toMatchObject({ status: 403, code: 'PARTICIPANT_LINK_REQUIRED' });

    // A credential that survives a later denial is not displayed.
    issue(database, pending.participantId, editionId);
    database.state.eligibility.find((row) => row.participantId === pending.participantId)!.status = 'denied';
    expect(
      await problem(service.currentCredential({ actor: athlete, query: query({ participantId: pending.participantId }) })),
    ).toMatchObject({ status: 403, code: 'NOT_ELIGIBLE' });
  });

  it('asks which profile to show when the account links to more than one', async () => {
    const { database, editionId, service } = setup();
    const a = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const b = database.seedRegistration(editionId, { eligibility: 'eligible' });
    database.seedAccountLink(athlete.userId, a.participantId);
    database.seedAccountLink(athlete.userId, b.participantId);
    issue(database, a.participantId, editionId);
    issue(database, b.participantId, editionId);
    expect(await problem(service.currentCredential({ actor: athlete, query: query() }))).toMatchObject({
      status: 409,
      code: 'PARTICIPANT_SELECTION_REQUIRED',
    });
    const chosen = await service.currentCredential({ actor: athlete, query: query({ participantId: b.participantId }) });
    expect(chosen.data.credentialId).toBe(database.state.qrCredentials[1]!.id);
  });

  it('refuses staff accounts without qr.self.read', async () => {
    const { editionId, service } = setup();
    const volunteer = actor('volunteer', [{ key: 'volunteer', editionId }]);
    expect(await problem(service.currentCredential({ actor: volunteer, query: query() }))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('rejects unknown query fields', () => {
    const result = currentQrQuerySchema.safeParse({ token: 'x' });
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });
});

describe('QrService.ownSangamId', () => {
  const idQuery = (input: Record<string, unknown> = {}) => ownSangamIdQuerySchema.parse(input);

  it('returns the assigned Sangam ID, or null before eligibility', async () => {
    const { database, editionId, service } = setup();
    const eligible = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0001' });
    database.seedAccountLink(athlete.userId, eligible.participantId);
    expect((await service.ownSangamId({ actor: athlete, query: idQuery() })).data).toEqual({
      participantId: eligible.participantId,
      sangamId: 'SGM-2026-0001',
      assignedAt: expect.any(String),
      status: 'assigned',
    });

    const other = actor('other-user', [{ key: 'participant', editionId: null }]);
    const pending = database.seedRegistration(editionId);
    database.seedAccountLink(other.userId, pending.participantId);
    expect((await service.ownSangamId({ actor: other, query: idQuery() })).data).toEqual({
      participantId: pending.participantId,
      sangamId: null,
      assignedAt: null,
      status: 'not_assigned',
    });
  });

  it('refuses unlinked accounts, other people, staff, and ambiguous selections', async () => {
    const { database, editionId, service } = setup();
    expect(await problem(service.ownSangamId({ actor: athlete, query: idQuery() }))).toMatchObject({
      status: 403,
      code: 'PARTICIPANT_LINK_REQUIRED',
    });
    const a = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0001' });
    const b = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0002' });
    const stranger = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0003' });
    database.seedAccountLink(athlete.userId, a.participantId);
    database.seedAccountLink(athlete.userId, b.participantId);
    expect(await problem(service.ownSangamId({ actor: athlete, query: idQuery() }))).toMatchObject({
      status: 409,
      code: 'MULTIPLE_PARTICIPANT_LINKS',
    });
    const chosen = await service.ownSangamId({ actor: athlete, query: idQuery({ participantId: b.participantId }) });
    expect(chosen.data.sangamId).toBe('SGM-2026-0002');
    expect(
      await problem(service.ownSangamId({ actor: athlete, query: idQuery({ participantId: stranger.participantId }) })),
    ).toMatchObject({ status: 403, code: 'PARTICIPANT_LINK_REQUIRED' });
    const volunteer = actor('volunteer', [{ key: 'volunteer', editionId }]);
    expect(await problem(service.ownSangamId({ actor: volunteer, query: idQuery() }))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(ownSangamIdQuerySchema.safeParse({ editionId }).success).toBe(false);
  });
});

describe('QrService.backfill', () => {
  it('issues missing credentials only for eligible participants, once, with an audit row', async () => {
    const { database, editionId, service } = setup();
    const eligible = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const alreadyIssued = database.seedRegistration(editionId, { eligibility: 'eligible' });
    const pending = database.seedRegistration(editionId);
    const denied = database.seedRegistration(editionId, { eligibility: 'denied' });
    issue(database, alreadyIssued.participantId, editionId);

    const input = { actor: admin, editionId, idempotencyKey: 'k1', requestId: 'r' };
    const result = await service.backfill(input);
    expect(result.data).toEqual({
      editionId,
      issued: [{ participantId: eligible.participantId, credentialId: expect.any(String) }],
      issuedCount: 1,
    });
    const holders = database.state.qrCredentials.map((row) => row.participantId);
    expect(holders).not.toContain(pending.participantId);
    expect(holders).not.toContain(denied.participantId);
    expect(await service.backfill(input)).toEqual(result);
    expect((await service.backfill({ ...input, idempotencyKey: 'k2' })).data.issuedCount).toBe(0);
    expect(database.state.qrCredentials).toHaveLength(2);
    expect(database.auditActions().filter((action) => action === 'qr.credentials_backfilled')).toHaveLength(2);
  });

  it('is administrator-only and checks the edition', async () => {
    const { editionId, service } = setup();
    const organizer = actor('organizer', [{ key: 'organizer', editionId }]);
    expect(await problem(service.backfill({ actor: organizer, editionId, idempotencyKey: 'k', requestId: 'r' }))).toMatchObject({
      status: 403,
    });
    expect(
      await problem(service.backfill({ actor: admin, editionId: randomUUID(), idempotencyKey: 'k', requestId: 'r' })),
    ).toMatchObject({ status: 404, code: 'EDITION_NOT_FOUND' });
  });
});
