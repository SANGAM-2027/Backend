import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../auth/role-catalog.js';
import { DEV_QR_SIGNING_SECRET } from '../config/env.js';
import type { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { QrKeyring } from '../qr/qr-keyring.js';
import { MemoryScannerRepository } from './memory-scanner.repository.js';
import { redemptionBodySchema, verificationBodySchema } from './scanner.schemas.js';
import { ScannerService } from './scanner.service.js';

function actor(userId: string, roles: { key: RoleKey; editionId: string | null }[]): Actor {
  return { userId, roles, permissions: new Set(roles.flatMap((role) => permissionsFor(role.key))) };
}

const keyring = QrKeyring.forSecret(DEV_QR_SIGNING_SECRET);
const otherKeyring = QrKeyring.forSecret('a-different-qr-signing-secret-for-tests-only');

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  return { status: (error as ApiProblem).getStatus(), code: (error as ApiProblem).problem.code };
}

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

function codeFor(database: MemoryDatabase, credentialId: string): string {
  const row = database.state.qrCredentials.find((item) => item.id === credentialId)!;
  return keyring.token(credentialId, Buffer.from(row.wrappedKeyHex, 'hex'));
}

function setup() {
  const repository = new MemoryScannerRepository();
  const database = repository.database;
  const editionId = database.seedEdition();
  const athlete = database.seedRegistration(editionId, { eligibility: 'eligible', sangamId: 'SGM-2026-0001', displayName: 'Asha' });
  const credentialId = issue(database, athlete.participantId, editionId);
  const userId = randomUUID();
  const volunteerId = database.seedVolunteer(userId, editionId);
  const scanner = actor(userId, [{ key: 'volunteer', editionId }]);
  return { database, editionId, athlete, credentialId, volunteerId, scanner, service: new ScannerService(repository, keyring) };
}

function verifyBody(input: { credentialToken?: string; manualReference?: string; clientEventId?: string }) {
  return verificationBodySchema.parse({
    entryChannel: input.manualReference ? 'manual' : 'qr',
    credentialToken: input.credentialToken ?? null,
    manualReference: input.manualReference ?? null,
    purpose: 'identity_verify',
    clientEventId: input.clientEventId ?? randomUUID(),
    clientScannedAt: '2026-12-20T07:00:00Z',
  });
}

function redeemBody(mealServiceId: string, input: { credentialToken?: string; manualReference?: string; clientEventId?: string }) {
  return redemptionBodySchema.parse({
    entryChannel: input.manualReference ? 'manual' : 'qr',
    credentialToken: input.credentialToken ?? null,
    manualReference: input.manualReference ?? null,
    mealServiceId,
    clientEventId: input.clientEventId ?? randomUUID(),
    clientScannedAt: '2026-12-20T07:00:00Z',
  });
}

describe('ScannerService.verify', () => {
  it('confirms a valid signed code and stores only a digest of it', async () => {
    const { database, editionId, credentialId, volunteerId, scanner, service } = setup();
    database.seedAssignment(volunteerId, editionId);
    const token = codeFor(database, credentialId);
    const body = verifyBody({ credentialToken: token });
    const result = await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId });
    expect(result.data).toMatchObject({
      result: 'valid',
      purpose: 'identity_verify',
      participant: { displayName: 'Asha', sangamId: 'SGM-2026-0001' },
      serverConfirmed: true,
    });
    expect(database.state.scanAttempts).toHaveLength(1);
    expect(database.state.scanAttempts[0]).toMatchObject({ result: 'valid', credentialId });
    expect(JSON.stringify(database.state)).not.toContain(token);

    const replay = await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId });
    expect(replay).toEqual(result);
    expect(database.state.scanAttempts).toHaveLength(1);
  });

  it('reports forged, tampered, malformed, revoked, and ineligible tokens', async () => {
    const { database, editionId, athlete, credentialId, volunteerId, scanner, service } = setup();
    database.seedAssignment(volunteerId, editionId);
    const check = async (credentialToken: string) => {
      const body = verifyBody({ credentialToken });
      return (await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId })).data;
    };
    const token = codeFor(database, credentialId);
    const [version, , mac] = token.split('.');
    expect(await check(`${version}.${randomUUID()}.${mac}`)).toMatchObject({ result: 'invalid', participant: null });
    const tamperedMac = Buffer.from(mac!, 'base64url');
    tamperedMac[5]! ^= 1;
    expect(await check(`${version}.${credentialId}.${tamperedMac.toString('base64url')}`)).toMatchObject({
      result: 'invalid',
      participant: null,
    });

    const forgedKey = otherKeyring.token(credentialId, otherKeyring.newWrappedKey());
    expect(await check(forgedKey)).toMatchObject({ result: 'invalid', participant: null });
    expect((await check('not-a-qr-code')).result).toBe('invalid');
    // Forged tokens name a real credential id but are not linked to its participant.
    expect(database.state.scanAttempts.every((row) => row.participantId === null && row.credentialId === null)).toBe(true);

    database.state.eligibility.find((row) => row.participantId === athlete.participantId)!.status = 'denied';
    expect(await check(token)).toMatchObject({ result: 'ineligible', participant: null });

    database.state.qrCredentials[0]!.revokedAt = new Date();
    expect((await check(token)).result).toBe('revoked');
    expect(database.state.scanAttempts.map((row) => row.result)).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'ineligible', 'revoked']);
  });

  it('keeps accepting the same static token until it is revoked', async () => {
    const { database, editionId, credentialId, volunteerId, scanner, service } = setup();
    database.seedAssignment(volunteerId, editionId);
    const token = codeFor(database, credentialId);
    database.state.qrCredentials[0]!.issuedAt = new Date(Date.now() - 30 * 86_400_000);
    for (let scan = 0; scan < 3; scan += 1) {
      const body = verifyBody({ credentialToken: token });
      expect((await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId })).data.result).toBe('valid');
    }
    database.state.qrCredentials[0]!.revokedAt = new Date();
    const replacement = issue(database, database.state.qrCredentials[0]!.participantId, editionId);
    const body = verifyBody({ credentialToken: token });
    expect((await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId })).data.result).toBe('revoked');
    const fresh = verifyBody({ credentialToken: codeFor(database, replacement) });
    expect((await service.verify({ actor: scanner, body: fresh, idempotencyKey: fresh.clientEventId })).data.result).toBe('valid');
  });

  it('accepts a manual Sangam ID or registration reference within the assignment edition', async () => {
    const { database, editionId, athlete, volunteerId, scanner, service } = setup();
    database.seedAssignment(volunteerId, editionId);
    for (const manualReference of ['sgm-2026-0001', athlete.reference]) {
      const body = verifyBody({ manualReference });
      const result = await service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId });
      expect(result.data).toMatchObject({ result: 'valid', entryChannel: 'manual', participant: { sangamId: 'SGM-2026-0001' } });
    }
    const unknown = verifyBody({ manualReference: 'SGM-2026-0999' });
    expect((await service.verify({ actor: scanner, body: unknown, idempotencyKey: unknown.clientEventId })).data.result).toBe('invalid');
  });

  it('records a denied attempt and answers 403 when the volunteer has no identity assignment', async () => {
    const { database, editionId, credentialId, volunteerId, scanner, service } = setup();
    const { mealServiceId, stationId } = database.seedMealService(editionId);
    database.seedAssignment(volunteerId, editionId, { mealServiceId, stationId });
    const body = verifyBody({ credentialToken: codeFor(database, credentialId) });
    expect(await problem(service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId }))).toMatchObject({
      status: 403,
      code: 'ASSIGNMENT_REQUIRED',
    });
    expect(await problem(service.verify({ actor: scanner, body, idempotencyKey: body.clientEventId }))).toMatchObject({ status: 403 });
    expect(database.state.scanAttempts).toEqual([expect.objectContaining({ result: 'denied', volunteerAssignmentId: null })]);
  });

  it('requires Idempotency-Key to equal clientEventId and refuses non-scanners', async () => {
    const { editionId, service, scanner } = setup();
    const body = verifyBody({ manualReference: 'SGM-2026-0001' });
    expect(await problem(service.verify({ actor: scanner, body, idempotencyKey: randomUUID() }))).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    const organizer = actor(randomUUID(), [{ key: 'organizer', editionId }]);
    expect(await problem(service.verify({ actor: organizer, body, idempotencyKey: body.clientEventId }))).toMatchObject({ status: 403 });
  });

  it('rejects unknown fields and mixed inputs', () => {
    const base = { entryChannel: 'qr', credentialToken: 'v1.x', purpose: 'identity_verify', clientEventId: randomUUID(), clientScannedAt: '2026-12-20T07:00:00Z' };
    expect(verificationBodySchema.safeParse({ ...base, participantId: randomUUID() }).error?.issues[0]?.code).toBe('unrecognized_keys');
    expect(verificationBodySchema.safeParse({ ...base, manualReference: 'SGM-2026-0001' }).success).toBe(false);
    expect(verificationBodySchema.safeParse({ ...base, purpose: 'food_redemption' }).success).toBe(false);
    expect(verificationBodySchema.safeParse({ ...base, entryChannel: 'manual', credentialToken: null, manualReference: 'hello' }).success).toBe(false);
  });
});

describe('ScannerService.redeem', () => {
  function foodSetup(status = 'open') {
    const context = setup();
    const { mealServiceId, stationId } = context.database.seedMealService(context.editionId, status);
    const assignmentId = context.database.seedAssignment(context.volunteerId, context.editionId, { mealServiceId, stationId });
    return { ...context, mealServiceId, stationId, assignmentId };
  }

  function entitle(database: MemoryDatabase, mealServiceId: string, participantId: string): string {
    const id = randomUUID();
    database.state.foodEntitlements.push({
      id,
      mealServiceId,
      participantId,
      registrationId: null,
      status: 'active',
      issuedAt: new Date(),
      issuedByUserId: null,
    });
    return id;
  }

  it('redeems once, then answers already_redeemed with the original serving', async () => {
    const { database, athlete, credentialId, mealServiceId, assignmentId, scanner, service } = foodSetup();
    const entitlementId = entitle(database, mealServiceId, athlete.participantId);
    const first = redeemBody(mealServiceId, { credentialToken: codeFor(database, credentialId) });
    const served = await service.redeem({ actor: scanner, body: first, idempotencyKey: first.clientEventId });
    expect(served.data).toMatchObject({
      result: 'redeemed',
      entitlementId,
      mealPeriod: 'lunch',
      participant: { displayName: 'Asha', sangamId: 'SGM-2026-0001' },
    });
    expect(database.state.foodRedemptions).toEqual([expect.objectContaining({ entitlementId, volunteerAssignmentId: assignmentId })]);

    expect(await service.redeem({ actor: scanner, body: first, idempotencyKey: first.clientEventId })).toEqual(served);

    const second = redeemBody(mealServiceId, { manualReference: 'SGM-2026-0001' });
    const duplicate = await service.redeem({ actor: scanner, body: second, idempotencyKey: second.clientEventId });
    expect(duplicate.data).toMatchObject({
      result: 'already_redeemed',
      redemptionId: served.data.redemptionId,
      redeemedAt: served.data.redeemedAt,
      stationName: 'Counter',
      redeemedBySameVolunteer: true,
    });

    const otherUser = randomUUID();
    const otherVolunteer = database.seedVolunteer(otherUser, database.state.editions[0]!.id);
    database.seedAssignment(otherVolunteer, database.state.editions[0]!.id, {
      mealServiceId,
      stationId: database.state.stations[0]!.id,
    });
    const third = redeemBody(mealServiceId, { credentialToken: codeFor(database, credentialId) });
    const colleague = actor(otherUser, [{ key: 'volunteer', editionId: database.state.editions[0]!.id }]);
    expect((await service.redeem({ actor: colleague, body: third, idempotencyKey: third.clientEventId })).data).toMatchObject({
      result: 'already_redeemed',
      redeemedBySameVolunteer: false,
    });
    expect(database.state.foodRedemptions).toHaveLength(1);
    expect(database.state.scanAttempts.map((row) => row.result)).toEqual(['redeemed', 'already_redeemed', 'already_redeemed']);
  });

  it('refuses pending participants, people without an entitlement, and closed services', async () => {
    const { database, editionId, credentialId, mealServiceId, volunteerId, scanner, service } = foodSetup();
    const pending = database.seedRegistration(editionId, { sangamId: 'SGM-2026-0002' });
    entitle(database, mealServiceId, pending.participantId);
    const pendingBody = redeemBody(mealServiceId, { manualReference: 'SGM-2026-0002' });
    expect((await service.redeem({ actor: scanner, body: pendingBody, idempotencyKey: pendingBody.clientEventId })).data.result).toBe('ineligible');

    const unentitled = redeemBody(mealServiceId, { credentialToken: codeFor(database, credentialId) });
    expect((await service.redeem({ actor: scanner, body: unentitled, idempotencyKey: unentitled.clientEventId })).data.result).toBe('not_entitled');

    const closed = database.seedMealService(editionId, 'closed');
    database.seedAssignment(volunteerId, editionId, closed);
    const late = redeemBody(closed.mealServiceId, { credentialToken: codeFor(database, credentialId) });
    expect((await service.redeem({ actor: scanner, body: late, idempotencyKey: late.clientEventId })).data.result).toBe('service_not_open');
    expect(database.state.foodRedemptions).toHaveLength(0);
  });

  it('denies a volunteer assigned to a different meal service', async () => {
    const { database, editionId, athlete, credentialId, scanner, service } = foodSetup();
    const other = database.seedMealService(editionId);
    entitle(database, other.mealServiceId, athlete.participantId);
    const body = redeemBody(other.mealServiceId, { credentialToken: codeFor(database, credentialId) });
    expect(await problem(service.redeem({ actor: scanner, body, idempotencyKey: body.clientEventId }))).toMatchObject({
      status: 403,
      code: 'ASSIGNMENT_REQUIRED',
    });
    expect(database.state.scanAttempts.at(-1)).toMatchObject({ result: 'denied', purpose: 'food_redemption', volunteerAssignmentId: null });
    expect(database.state.foodRedemptions).toHaveLength(0);
  });

  it('refuses to reuse one clientEventId for a different scan', async () => {
    const { database, athlete, credentialId, mealServiceId, scanner, service } = foodSetup();
    entitle(database, mealServiceId, athlete.participantId);
    const clientEventId = randomUUID();
    const verify = verifyBody({ manualReference: 'SGM-2026-0001', clientEventId });
    await problem(service.verify({ actor: scanner, body: verify, idempotencyKey: clientEventId }));
    const body = redeemBody(mealServiceId, { credentialToken: codeFor(database, credentialId), clientEventId });
    expect(await problem(service.redeem({ actor: scanner, body, idempotencyKey: clientEventId }))).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });
});
