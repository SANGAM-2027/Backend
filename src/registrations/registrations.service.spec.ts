import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env.js';
import type { MemoryDatabase } from '../database/memory-database.js';
import { ApiProblem } from '../http/api-problem.js';
import { REGISTRATION_REFERENCE_PATTERN } from './identifiers.js';
import { MemoryRegistrationsRepository } from './memory-registrations.repository.js';
import { websiteRegistrationSchema, type WebsiteRegistration } from './registrations.schemas.js';
import { RegistrationsService } from './registrations.service.js';

const DAY = 86_400_000;

function config(enabled = true): ConfigService<Env, true> {
  return { get: (key: keyof Env) => (key === 'PUBLIC_REGISTRATION_ENABLED' ? enabled : undefined) } as unknown as ConfigService<
    Env,
    true
  >;
}

function websitePayload(overrides: Partial<WebsiteRegistration> = {}): WebsiteRegistration {
  return {
    registrationType: 'individual',
    personal: {
      fullName: 'Asha Rao',
      email: 'Asha@Example.org',
      phone: '+91 98765 43210',
      institution: 'City School',
      city: 'Pune',
      age: 19,
    },
    disability: { category: 'visual', udidNumber: 'MH-1234-5678' },
    accessibility: { needs: ['screen-reader-material'] },
    events: ['athletics'],
    emergencyContact: { name: 'Ravi Rao', relation: 'Parent', phone: '9876543210' },
    food: { preference: 'veg' },
    consent: { informationAccurate: true, medicalFitness: true, mediaConsent: false, dataProcessing: true },
    ...overrides,
  };
}

function seedOpenEdition(database: MemoryDatabase, options: { open?: boolean } = {}): string {
  const now = Date.now();
  const id = randomUUID();
  database.state.editions.push({
    id,
    editionKey: `e-${id.slice(0, 6)}`,
    displayName: 'Sangam 2026',
    status: 'active',
    timeZone: 'Asia/Kolkata',
    registrationOpensAt: new Date(now - DAY),
    registrationClosesAt: new Date(options.open === false ? now - 1000 : now + DAY),
    startsAt: null,
    endsAt: null,
    version: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  for (const [key, status] of [
    ['athletics', 'published'],
    ['chess', 'published'],
    ['badminton', 'draft'],
  ] as const) {
    database.state.events.push({
      id: randomUUID(),
      editionId: id,
      sportKey: key,
      key,
      displayName: key,
      status,
      registrationOpensAt: null,
      registrationClosesAt: null,
      updatedAt: new Date(),
    });
  }
  return id;
}

function setup(options: { open?: boolean; enabled?: boolean } = {}) {
  const repository = new MemoryRegistrationsRepository();
  const editionId = seedOpenEdition(repository.database, options);
  const service = new RegistrationsService(repository, config(options.enabled ?? true));
  return { repository, service, editionId, state: () => repository.database.state };
}

async function problem(promise: Promise<unknown>): Promise<{ status: number; code: string; detail: string }> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiProblem);
  const apiProblem = error as ApiProblem;
  return { status: apiProblem.getStatus(), code: apiProblem.problem.code, detail: apiProblem.problem.detail };
}

describe('RegistrationsService.submitWebsite', () => {
  it('stores a pending individual registration without a Sangam ID or meal entitlement', async () => {
    const { service, state, editionId } = setup();
    const result = await service.submitWebsite({ payload: websitePayload(), idempotencyKey: 'key-1', requestId: 'r' });

    expect(result.status).toBe(201);
    expect(result.body.ok).toBe(true);
    expect(result.body.id).toMatch(REGISTRATION_REFERENCE_PATTERN);

    const [registration] = state().registrations;
    expect(registration).toMatchObject({ editionId, status: 'submitted', applicantEmail: 'asha@example.org' });
    expect(state().participants[0]).toMatchObject({ sangamId: null, sangamIdAssignedAt: null });
    expect(state().eligibility).toEqual([
      expect.objectContaining({ registrationId: registration!.id, status: 'pending', decidedAt: null }),
    ]);
    expect(state().foodEntitlements).toHaveLength(0);
    expect(state().eventRegistrations).toHaveLength(1);
    expect(state().consents.find((row) => row.consentKey === 'media')?.choice).toBe('declined');
    expect(state().consents.find((row) => row.consentKey === 'data_processing')?.choice).toBe('granted');
    expect(state().accessibilityRecords[0]).toMatchObject({ category: 'visual', needKeys: ['screen-reader-material'] });
    expect(JSON.stringify(state())).not.toContain('MH-1234-5678');
    expect(state().audits.map((entry) => entry.action)).toEqual(['registration.submitted']);
  });

  it('stores a registration without a food preference when the form omits it', async () => {
    const { service, state } = setup();
    const { food: _food, ...payload } = websitePayload();
    expect(websiteRegistrationSchema.safeParse(payload).success).toBe(true);

    const result = await service.submitWebsite({ payload, idempotencyKey: 'key-no-food', requestId: 'r' });

    expect(result.status).toBe(201);
    expect(state().registrations).toHaveLength(1);
    expect(state().foodPreferences).toHaveLength(0);
  });

  it('still stores a food preference sent by an older client', async () => {
    const { service, state } = setup();
    await service.submitWebsite({ payload: websitePayload(), idempotencyKey: 'key-food', requestId: 'r' });
    expect(state().foodPreferences).toEqual([expect.objectContaining({ preferenceKey: 'veg' })]);
  });

  it('replays the same key and body without a second registration', async () => {
    const { service, state } = setup();
    const first = await service.submitWebsite({ payload: websitePayload(), idempotencyKey: 'key-1', requestId: 'r' });
    const replay = await service.submitWebsite({ payload: websitePayload(), idempotencyKey: 'key-1', requestId: 'r' });
    expect(replay).toEqual({ status: 200, body: first.body });
    expect(state().registrations).toHaveLength(1);
  });

  it('rejects a reused key with a different body', async () => {
    const { service, state } = setup();
    await service.submitWebsite({ payload: websitePayload(), idempotencyKey: 'key-1', requestId: 'r' });
    const reused = await problem(
      service.submitWebsite({ payload: websitePayload({ events: ['chess'] }), idempotencyKey: 'key-1', requestId: 'r' }),
    );
    expect(reused).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    expect(state().registrations).toHaveLength(1);
  });

  it('opens a duplicate review for a second registration with the same email', async () => {
    const { service, state } = setup();
    await service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' });
    await service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' });
    expect(state().registrations).toHaveLength(2);
    expect(state().duplicateReviews).toEqual([
      expect.objectContaining({ registrationId: state().registrations[1]!.id, reason: 'email_edition_type' }),
    ]);
  });

  it('refuses closed registration, unpublished events, and other registration types', async () => {
    const closed = setup({ open: false });
    expect(await problem(closed.service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' }))).toMatchObject({
      status: 422,
      code: 'REGISTRATION_CLOSED',
      detail: 'Registration is closed.',
    });

    const { service, state } = setup();
    expect(
      await problem(service.submitWebsite({ payload: websitePayload({ events: ['badminton'] }), idempotencyKey: null, requestId: 'r' })),
    ).toMatchObject({ status: 422, code: 'EVENT_NOT_AVAILABLE' });
    expect(
      await problem(service.submitWebsite({ payload: websitePayload({ events: ['swimming'] }), idempotencyKey: null, requestId: 'r' })),
    ).toMatchObject({ status: 422, code: 'EVENT_NOT_AVAILABLE' });
    expect(
      await problem(
        service.submitWebsite({ payload: websitePayload({ registrationType: 'team' }), idempotencyKey: null, requestId: 'r' }),
      ),
    ).toMatchObject({ status: 422, code: 'DOMAIN_RULE_VIOLATION' });
    expect(state().registrations).toHaveLength(0);
    expect(state().participants).toHaveLength(0);
  });

  it('fails closed when two editions are open or public registration is disabled', async () => {
    const { service, repository } = setup();
    seedOpenEdition(repository.database);
    expect(await problem(service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' }))).toMatchObject({
      status: 503,
    });

    const disabled = setup({ enabled: false });
    expect(
      await problem(disabled.service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' })),
    ).toMatchObject({ status: 503, detail: 'Registration is temporarily unavailable.' });
  });
});

describe('websiteRegistrationSchema', () => {
  it('accepts the website individual payload', () => {
    expect(websiteRegistrationSchema.safeParse(websitePayload()).success).toBe(true);
  });

  it('rejects unknown fields at the top level and in nested objects', () => {
    for (const body of [
      { ...websitePayload(), sangamId: 'SGM-2026-0001' },
      { ...websitePayload(), personal: { ...websitePayload().personal, role: 'organizer' } },
      { ...websitePayload(), consent: { ...websitePayload().consent, foodEntitlement: true } },
    ]) {
      const result = websiteRegistrationSchema.safeParse(body);
      expect(result.success).toBe(false);
      expect(result.error?.issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    }
  });

  it('enforces individual-athlete rules and required consents', () => {
    const invalid: unknown[] = [
      websitePayload({ events: [] }),
      websitePayload({ disability: undefined }),
      websitePayload({ consent: { informationAccurate: true, medicalFitness: false, mediaConsent: true, dataProcessing: true } }),
      websitePayload({ consent: { informationAccurate: true, medicalFitness: true, mediaConsent: true, dataProcessing: false } }),
      websitePayload({ events: ['athletics', 'athletics'] }),
      websitePayload({ food: { preference: 'other' } }),
      { ...websitePayload(), personal: { ...websitePayload().personal, phone: '12345' } },
    ];
    for (const body of invalid) expect(websiteRegistrationSchema.safeParse(body).success).toBe(false);
  });
});
