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

function teamPayload(): WebsiteRegistration {
  return websitePayload({
    registrationType: 'team',
    team: {
      name: 'Pune Rockets',
      members: [
        { name: 'Kiran Shah', age: 17, disabilityCategory: 'locomotor' },
        { name: 'Meera Iyer', age: null, disabilityCategory: '' },
      ],
    },
  });
}

function escortPayload(): WebsiteRegistration {
  const { disability: _disability, ...rest } = websitePayload({ registrationType: 'escort', events: [], accompanying: 'Asha Rao' });
  return { ...rest, personal: { ...rest.personal, fullName: 'Ravi Rao', email: 'ravi@example.org' } };
}

function staffPayload(registrationType: 'official' | 'volunteer'): WebsiteRegistration {
  const { disability: _disability, ...rest } = websitePayload({
    registrationType,
    events: registrationType === 'official' ? ['chess'] : [],
    consent: { informationAccurate: true, medicalFitness: false, mediaConsent: false, dataProcessing: true },
  });
  return { ...rest, personal: { ...rest.personal, email: `${registrationType}@example.org` } };
}

function setAccess(state: MemoryDatabase['state'], editionId: string, switches: Record<string, boolean>): void {
  for (const [registrationType, isOpen] of Object.entries(switches)) {
    state.registrationTypeAccess.push({ editionId, registrationType, isOpen, updatedByUserId: null, updatedAt: new Date() });
  }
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

  it('stores registrations without disability or accessibility details when the form omits them', async () => {
    const { service, state, editionId } = setup();
    setAccess(state(), editionId, { team: true });
    const { disability: _disability, accessibility: _accessibility, ...individual } = websitePayload();
    const { disability: _d, accessibility: _a, ...team } = teamPayload();
    const teamWithoutMemberCategories = {
      ...team,
      personal: { ...team.personal, email: 'captain@example.org' },
      team: { name: team.team!.name, members: team.team!.members.map(({ name, age }) => ({ name, age })) },
    };
    for (const payload of [individual, teamWithoutMemberCategories]) {
      expect(websiteRegistrationSchema.safeParse(payload).success).toBe(true);
    }

    expect((await service.submitWebsite({ payload: individual, idempotencyKey: 'key-no-access', requestId: 'r' })).status).toBe(201);
    expect(
      (await service.submitWebsite({ payload: teamWithoutMemberCategories, idempotencyKey: 'key-no-access-team', requestId: 'r' })).status,
    ).toBe(201);
    expect(state().registrations).toHaveLength(2);
    expect(state().accessibilityRecords).toHaveLength(0);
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
      await problem(service.submitWebsite({ payload: teamPayload(), idempotencyKey: null, requestId: 'r' })),
    ).toMatchObject({ status: 422, code: 'REGISTRATION_TYPE_CLOSED' });
    expect(state().registrations).toHaveLength(0);
    expect(state().participants).toHaveLength(0);
  });

  it('keeps only individual open by default and follows the stored switch for each type', async () => {
    const { service, state, editionId } = setup();
    for (const payload of [teamPayload(), escortPayload(), staffPayload('official'), staffPayload('volunteer')]) {
      expect(await problem(service.submitWebsite({ payload, idempotencyKey: null, requestId: 'r' }))).toMatchObject({
        status: 422,
        code: 'REGISTRATION_TYPE_CLOSED',
      });
    }

    setAccess(state(), editionId, { individual: false, official: true, volunteer: true });
    expect(await problem(service.submitWebsite({ payload: websitePayload(), idempotencyKey: null, requestId: 'r' }))).toMatchObject({
      code: 'REGISTRATION_TYPE_CLOSED',
    });
    for (const type of ['official', 'volunteer'] as const) {
      const result = await service.submitWebsite({ payload: staffPayload(type), idempotencyKey: null, requestId: 'r' });
      expect(result.status).toBe(201);
    }
    expect(state().registrations.map((row) => row.registrationType)).toEqual(['official', 'volunteer']);
  });

  it('stores a team with a profile, pending eligibility, and event selections for every member', async () => {
    const { service, state, editionId } = setup();
    setAccess(state(), editionId, { team: true });
    const result = await service.submitWebsite({ payload: teamPayload(), idempotencyKey: 'team-1', requestId: 'r' });
    expect(result.status).toBe(201);

    const [registration] = state().registrations;
    expect(registration).toMatchObject({ registrationType: 'team', teamName: 'Pune Rockets', accompanyingName: null });
    expect(state().teams).toEqual([
      expect.objectContaining({ registrationId: registration!.id, name: 'Pune Rockets', captainParticipantId: registration!.participantId }),
    ]);
    expect(state().teamMembers.map((row) => [row.name, row.age, row.sortOrder])).toEqual([
      ['Kiran Shah', 17, 0],
      ['Meera Iyer', null, 1],
    ]);
    expect(state().participants.map((row) => [row.displayName, row.email])).toEqual([
      ['Asha Rao', 'asha@example.org'],
      ['Kiran Shah', null],
      ['Meera Iyer', null],
    ]);
    const memberIds = state().teamMembers.map((row) => row.id);
    expect(state().eligibility.map((row) => [row.status, row.teamMemberId ?? null])).toEqual([
      ['pending', null],
      ['pending', memberIds[0]],
      ['pending', memberIds[1]],
    ]);
    expect(state().eventRegistrations).toHaveLength(3);
    expect(state().audits[0]?.changeSummary).toMatchObject({ registrationType: 'team', teamMemberCount: 2 });
  });

  it('stores the participant an escort accompanies', async () => {
    const { service, state, editionId } = setup();
    setAccess(state(), editionId, { escort: true });
    await service.submitWebsite({ payload: escortPayload(), idempotencyKey: null, requestId: 'r' });
    expect(state().registrations[0]).toMatchObject({ registrationType: 'escort', accompanyingName: 'Asha Rao', teamName: null });
    expect(state().eventRegistrations).toHaveLength(0);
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
      websitePayload({ consent: { informationAccurate: true, medicalFitness: false, mediaConsent: true, dataProcessing: true } }),
      websitePayload({ consent: { informationAccurate: true, medicalFitness: true, mediaConsent: true, dataProcessing: false } }),
      websitePayload({ events: ['athletics', 'athletics'] }),
      websitePayload({ food: { preference: 'other' } }),
      { ...websitePayload(), personal: { ...websitePayload().personal, phone: '12345' } },
    ];
    for (const body of invalid) expect(websiteRegistrationSchema.safeParse(body).success).toBe(false);
  });

  it('accepts each website registration type and enforces its own fields', () => {
    for (const body of [teamPayload(), escortPayload(), staffPayload('official'), staffPayload('volunteer')]) {
      expect(websiteRegistrationSchema.safeParse(body).success).toBe(true);
    }
    const invalid: unknown[] = [
      { ...teamPayload(), team: undefined },
      { ...teamPayload(), events: [] },
      { ...escortPayload(), accompanying: undefined },
      { ...escortPayload(), events: ['chess'] },
      { ...staffPayload('volunteer'), events: ['chess'] },
      { ...staffPayload('official'), accompanying: 'Asha Rao' },
      { ...websitePayload(), team: teamPayload().team },
    ];
    for (const body of invalid) expect(websiteRegistrationSchema.safeParse(body).success).toBe(false);
  });
});
