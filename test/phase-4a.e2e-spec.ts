import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { signDevIdToken } from '../src/auth/google-id-token.js';
import { MemoryAuthRepository } from '../src/auth/memory-auth.repository.js';
import type { RoleKey } from '../src/auth/role-catalog.js';
import { DEV_ID_TOKEN_SECRET } from '../src/config/env.js';
import { MemoryDatabase } from '../src/database/memory-database.js';
import { EditionsRepository } from '../src/editions/editions.repository.js';
import { EVENT_CATALOG } from '../src/editions/event-catalog.js';
import { MemoryEditionsRepository } from '../src/editions/memory-editions.repository.js';
import { EligibilityRepository } from '../src/eligibility/eligibility.repository.js';
import { MemoryEligibilityRepository } from '../src/eligibility/memory-eligibility.repository.js';
import { InvitationsRepository } from '../src/invitations/invitations.repository.js';
import { MemoryInvitationsRepository } from '../src/invitations/memory-invitations.repository.js';
import { MemoryRegistrationsRepository } from '../src/registrations/memory-registrations.repository.js';
import { REGISTRATION_REFERENCE_PATTERN, SANGAM_ID_PATTERN } from '../src/registrations/identifiers.js';
import { RegistrationsRepository } from '../src/registrations/registrations.repository.js';

const DAY = 86_400_000;

const idempotencyKeys = new Map<string, string>();

/** Stable UUID Idempotency-Key per readable test label. */
function idem(label: string): string {
  if (!idempotencyKeys.has(label)) idempotencyKeys.set(label, randomUUID());
  return idempotencyKeys.get(label)!;
}

function configureEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.BOOTSTRAP_TOKEN = 'test-bootstrap-token-value';
  process.env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT = 'admin-google-subject';
  process.env.AUTH_DEV_ID_TOKEN_SECRET = DEV_ID_TOKEN_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.DATABASE_URL;
  delete process.env.SESSION_COOKIE_SECURE;
  delete process.env.INVITATION_TTL_SECONDS;
  delete process.env.PUBLIC_REGISTRATION_ENABLED;
}

function cookieValue(setCookie: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const row = list.find((item) => item.startsWith(`${name}=`));
  if (!row) throw new Error(`missing ${name} cookie`);
  return row.split(';')[0]?.slice(name.length + 1) ?? '';
}

function websitePayload(email: string, events: string[] = ['athletics']) {
  return {
    registrationType: 'individual',
    personal: {
      fullName: 'Asha Rao',
      email,
      phone: '+91 98765 43210',
      institution: 'City School',
      city: 'Pune',
      age: 19,
    },
    disability: { category: 'visual' },
    accessibility: { needs: ['screen-reader-material'] },
    events,
    emergencyContact: { name: 'Ravi Rao', relation: 'Parent', phone: '9876543210' },
    food: { preference: 'veg' },
    consent: { informationAccurate: true, medicalFitness: true, mediaConsent: true, dataProcessing: true },
  };
}

interface Session {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
}

describe('Phase 4A HTTP: editions, registration, invitations, eligibility', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start() {
    configureEnv();
    const database = new MemoryDatabase();
    const auth = new MemoryAuthRepository();
    const invitations = new MemoryInvitationsRepository(database, {
      userEmail: (userId) => auth.userEmail(userId),
      onInsert: (row) =>
        auth.seedInvitationDigest({
          id: row.id,
          emailNormalized: row.emailNormalized,
          roleKey: row.roleKey as RoleKey,
          editionId: row.editionId,
          createdByUserId: row.createdByUserId,
          digestHex: row.digestHex,
          expiresAt: row.expiresAt,
        }),
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthRepository)
      .useValue(auth)
      .overrideProvider(EditionsRepository)
      .useValue(new MemoryEditionsRepository(database))
      .overrideProvider(RegistrationsRepository)
      .useValue(new MemoryRegistrationsRepository(database))
      .overrideProvider(EligibilityRepository)
      .useValue(new MemoryEligibilityRepository(database))
      .overrideProvider(InvitationsRepository)
      .useValue(invitations)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return { database, server: app.getHttpServer() };
  }

  async function signIn(server: unknown, sub: string, email: string, invitationToken?: string): Promise<Session> {
    const agent = request.agent(server as Parameters<typeof request.agent>[0]);
    const idToken = await signDevIdToken({ sub, email }, DEV_ID_TOKEN_SECRET);
    const response = await agent
      .post('/api/v1/auth/google')
      .send(invitationToken ? { idToken, invitationToken } : { idToken })
      .expect(200);
    return { agent, csrf: cookieValue(response.headers['set-cookie'], 'sangam_csrf') };
  }

  async function bootstrapAdmin(server: unknown): Promise<Session> {
    const agent = request.agent(server as Parameters<typeof request.agent>[0]);
    const response = await agent
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: await signDevIdToken({ sub: 'admin-google-subject', email: 'admin@example.org' }, DEV_ID_TOKEN_SECRET) })
      .expect(201);
    return { agent, csrf: cookieValue(response.headers['set-cookie'], 'sangam_csrf') };
  }

  function createEdition(admin: Session, editionKey: string, key = `create-${editionKey}`) {
    return admin.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem(key))
      .send({
        editionKey,
        displayName: `Sangam ${editionKey}`,
        timeZone: 'Asia/Kolkata',
        startsAt: '2026-12-20T09:00:00+05:30',
        endsAt: '2026-12-21T18:00:00+05:30',
      });
  }

  async function inviteAndSignIn(
    server: unknown,
    inviter: Session,
    input: { email: string; role: 'organizer' | 'volunteer'; editionId: string; sub: string },
  ): Promise<Session> {
    const invited = await inviter.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', inviter.csrf)
      .send({ email: input.email, role: input.role, editionId: input.editionId })
      .expect(201);
    expect(invited.headers['cache-control']).toBe('no-store');
    expect(invited.headers['referrer-policy']).toBe('no-referrer');
    expect(invited.body.data).toMatchObject({ role: input.role, editionId: input.editionId, status: 'pending' });
    return signIn(server, input.sub, input.email, invited.body.data.invitationToken);
  }

  /** Admin creates the edition, invites an organizer, who publishes events and opens registration. */
  async function openEdition() {
    const { database, server } = await start();
    const admin = await bootstrapAdmin(server);
    const created = await createEdition(admin, '2026').expect(201);
    const edition = created.body.data;
    const organizer = await inviteAndSignIn(server, admin, {
      email: 'lead@example.org',
      role: 'organizer',
      editionId: edition.id,
      sub: 'organizer-sub',
    });
    for (const key of ['athletics', 'chess']) {
      const event = edition.events.find((item: { key: string }) => item.key === key);
      await organizer.agent
        .patch(`/api/v1/organizer/events/${event.id}`)
        .set('X-CSRF-Token', organizer.csrf)
        .send({ status: 'published', expectedStatus: 'draft' })
        .expect(200);
    }
    const opened = await organizer.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({
        status: 'active',
        registrationOpensAt: new Date(Date.now() - DAY).toISOString(),
        registrationClosesAt: new Date(Date.now() + DAY).toISOString(),
        version: 1,
      })
      .expect(200);
    return { database, server, admin, organizer, edition, editionVersion: opened.body.data.version as number };
  }

  function register(server: unknown, email: string, key?: string) {
    const call = request(server as Parameters<typeof request>[0]).post('/registrations');
    if (key) call.set('Idempotency-Key', idem(key));
    return call.send(websitePayload(email));
  }

  it('creates an edition with the eight catalog events, idempotently and for administrators only', async () => {
    const { server } = await start();
    const admin = await bootstrapAdmin(server);

    await admin.agent.post('/api/v1/admin/editions').send({}).expect(403);
    const missingKey = await admin.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', admin.csrf)
      .send({ editionKey: '2026', displayName: 'Sangam 2026', timeZone: 'Asia/Kolkata' })
      .expect(400);
    expect(missingKey.body.errors[0]).toMatchObject({ field: 'Idempotency-Key' });

    const unknown = await admin.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem('unknown-1'))
      .send({ editionKey: '2026', displayName: 'Sangam 2026', timeZone: 'Asia/Kolkata', registrationOpen: true })
      .expect(400);
    expect(unknown.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(unknown.body.errors).toEqual([{ field: 'registrationOpen', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' }]);

    const created = await createEdition(admin, '2026').expect(201);
    expect(created.body.data).toMatchObject({ editionKey: '2026', status: 'draft', version: 1 });
    expect(created.body.data.events).toHaveLength(EVENT_CATALOG.length);
    expect(created.body.data.events.map((event: { key: string }) => event.key).sort()).toEqual(
      EVENT_CATALOG.map((event) => event.key).sort(),
    );

    const replay = await createEdition(admin, '2026').expect(200);
    expect(replay.body).toEqual(created.body);

    const reused = await admin.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem('create-2026'))
      .send({ editionKey: '2027', displayName: 'Sangam 2027', timeZone: 'Asia/Kolkata' })
      .expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const duplicate = await createEdition(admin, '2026', 'create-again').expect(409);
    expect(duplicate.body.code).toBe('EDITION_KEY_EXISTS');

    const athlete = await signIn(server, 'athlete-sub', 'athlete@example.org');
    await athlete.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', athlete.csrf)
      .set('Idempotency-Key', idem('athlete-1'))
      .send({ editionKey: '2028', displayName: 'x', timeZone: 'UTC' })
      .expect(403);
  });

  it('lets only the edition organizer open registration and publish events', async () => {
    const { server, admin, organizer, edition, editionVersion } = await openEdition();
    expect(editionVersion).toBe(2);

    const read = await organizer.agent.get(`/api/v1/organizer/editions/${edition.id}`).expect(200);
    expect(read.body.data).toMatchObject({ status: 'active', version: 2 });
    const published = read.body.data.events.filter((event: { status: string }) => event.status === 'published');
    expect(published.map((event: { key: string }) => event.key).sort()).toEqual(['athletics', 'chess']);

    await admin.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ registrationClosesAt: new Date().toISOString(), version: 2 })
      .expect(403);
    await admin.agent.get(`/api/v1/organizer/editions/${edition.id}`).expect(403);

    const stale = await organizer.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ registrationClosesAt: new Date().toISOString(), version: 1 })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    const unknown = await organizer.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ version: 2, registrationOpen: false })
      .expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'registrationOpen', code: 'UNKNOWN_FIELD' });

    await organizer.agent
      .patch('/api/v1/organizer/editions/not-a-uuid')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ version: 2, registrationClosesAt: null })
      .expect(400);

    const second = await createEdition(admin, '2027').expect(201);
    await organizer.agent
      .patch(`/api/v1/organizer/events/${second.body.data.events[0].id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ status: 'published', expectedStatus: 'draft' })
      .expect(403);

    await register(server, 'athlete@example.org').expect(201);
    await organizer.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ registrationClosesAt: new Date().toISOString(), version: 2 })
      .expect(200);
    const closed = await register(server, 'late@example.org').expect(422);
    expect(closed.body).toEqual({ message: 'Registration is closed.' });
  });

  it('registers an individual athlete as pending, idempotently, with website-shaped errors', async () => {
    const { database, server } = await openEdition();

    const unknown = await request(server)
      .post('/registrations')
      .send({ ...websitePayload('athlete@example.org'), sangamId: 'SGM-2026-0001' })
      .expect(400);
    expect(unknown.body).toEqual({ message: 'The form sent a field that is not accepted.' });

    const nested = await request(server)
      .post('/registrations')
      .send({ ...websitePayload('athlete@example.org'), food: { preference: 'veg', mealsPerDay: 3 } })
      .expect(400);
    expect(nested.body).toEqual({ message: 'The form sent a field that is not accepted.' });

    const invalid = await request(server)
      .post('/registrations')
      .send({ ...websitePayload('athlete@example.org'), events: [] })
      .expect(400);
    expect(invalid.body).toEqual({ message: 'One or more fields need correction.' });

    const draftEvent = await request(server)
      .post('/registrations')
      .send(websitePayload('athlete@example.org', ['badminton']))
      .expect(422);
    expect(draftEvent.body.message).toEqual(expect.any(String));

    const created = await register(server, 'Athlete@Example.org', 'website-key-1').expect(201);
    expect(created.body).toEqual({ ok: true, id: expect.stringMatching(REGISTRATION_REFERENCE_PATTERN) });

    const replay = await register(server, 'Athlete@Example.org', 'website-key-1').expect(200);
    expect(replay.body).toEqual(created.body);

    const reused = await register(server, 'other@example.org', 'website-key-1').expect(409);
    expect(reused.body).toEqual({ message: expect.any(String) });

    await request(server).post('/registrations').set('Idempotency-Key', 'bad key!').send(websitePayload('a@example.org')).expect(400);

    expect(database.state.registrations).toHaveLength(1);
    expect(database.state.participants[0]).toMatchObject({ sangamId: null });
    expect(database.state.eligibility[0]).toMatchObject({ status: 'pending' });
    expect(database.state.foodEntitlements).toHaveLength(0);
  });

  it('lets only the administrator mark participants eligible and assigns sequential Sangam IDs', async () => {
    const { database, server, admin, organizer, edition } = await openEdition();
    for (const email of ['one@example.org', 'two@example.org', 'three@example.org', 'four@example.org']) {
      await register(server, email).expect(201);
    }
    const targets = database.state.eligibility.map((row) => ({
      registrationId: row.registrationId,
      participantId: row.participantId,
    }));
    const path = (target: { registrationId: string; participantId: string }) =>
      `/api/v1/organizer/registrations/${target.registrationId}/participants/${target.participantId}/eligibility-decisions`;
    const approve = { decision: 'eligible', expectedStatus: 'pending' };
    const first = targets[0]!;

    await request(server).post(path(first)).set('Idempotency-Key', idem('x')).send(approve).expect(401);
    const volunteer = await inviteAndSignIn(server, organizer, {
      email: 'scan@example.org',
      role: 'volunteer',
      editionId: edition.id,
      sub: 'volunteer-sub',
    });
    const athlete = await signIn(server, 'athlete-sub', 'one@example.org');
    for (const caller of [organizer, volunteer, athlete]) {
      const denied = await caller.agent
        .post(path(first))
        .set('X-CSRF-Token', caller.csrf)
        .set('Idempotency-Key', idem('x'))
        .send(approve)
        .expect(403);
      expect(denied.body.code).toBe('FORBIDDEN');
    }
    expect(database.state.eligibility.every((row) => row.status === 'pending')).toBe(true);

    const unknown = await admin.agent
      .post(path(first))
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem('decide-0'))
      .send({ ...approve, sangamId: 'SGM-2026-0001' })
      .expect(400);
    expect(unknown.body.errors).toEqual([{ field: 'sangamId', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' }]);

    await admin.agent.post(path(first)).set('X-CSRF-Token', admin.csrf).send(approve).expect(400);
    await admin.agent.post(path(first)).set('Idempotency-Key', idem('no-csrf')).send(approve).expect(403);

    const ids: string[] = [];
    for (const [index, target] of targets.slice(0, 2).entries()) {
      const decided = await admin.agent
        .post(path(target))
        .set('X-CSRF-Token', admin.csrf)
        .set('Idempotency-Key', idem(`decide-${index + 1}`))
        .send(approve)
        .expect(200);
      expect(decided.body.data).toMatchObject({ ...target, eligibility: 'eligible', qrCredentialStatus: 'not_issued' });
      expect(decided.body.data.sangamId).toMatch(SANGAM_ID_PATTERN);
      ids.push(decided.body.data.sangamId);
    }
    expect(ids).toEqual(['SGM-2026-0001', 'SGM-2026-0002']);

    const parallel = await Promise.all(
      targets.slice(2).map((target, index) =>
        admin.agent
          .post(path(target))
          .set('X-CSRF-Token', admin.csrf)
          .set('Idempotency-Key', idem(`parallel-${index}`))
          .send(approve)
          .expect(200),
      ),
    );
    expect(parallel.map((response) => response.body.data.sangamId).sort()).toEqual(['SGM-2026-0003', 'SGM-2026-0004']);

    const replay = await admin.agent
      .post(path(first))
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem('decide-1'))
      .send(approve)
      .expect(200);
    expect(replay.body.data.sangamId).toBe('SGM-2026-0001');

    const stale = await admin.agent
      .post(path(first))
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', idem('decide-stale'))
      .send(approve)
      .expect(409);
    expect(stale.body.code).toBe('STATUS_CONFLICT');

    expect(database.state.foodEntitlements).toHaveLength(0);
    expect(database.state.audits.filter((entry) => entry.action === 'eligibility.decided').map((entry) => entry.actorRoleKey)).toEqual(
      Array(4).fill('system_administrator'),
    );
  });

  it('lets the organizer, not the administrator, invite volunteers', async () => {
    const { server, admin, organizer, edition } = await openEdition();

    const adminVolunteer = await admin.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', admin.csrf)
      .send({ email: 'scan@example.org', role: 'volunteer', editionId: edition.id })
      .expect(403);
    expect(adminVolunteer.body.code).toBe('FORBIDDEN');

    await organizer.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ email: 'peer@example.org', role: 'organizer', editionId: edition.id })
      .expect(403);

    const unknown = await organizer.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ email: 'scan@example.org', role: 'volunteer', editionId: edition.id, permissions: ['system.manage'] })
      .expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'permissions', code: 'UNKNOWN_FIELD' });

    await organizer.agent
      .post('/api/v1/organizer/invitations')
      .send({ email: 'scan@example.org', role: 'volunteer', editionId: edition.id })
      .expect(403);

    const volunteer = await inviteAndSignIn(server, organizer, {
      email: 'scan@example.org',
      role: 'volunteer',
      editionId: edition.id,
      sub: 'volunteer-sub',
    });
    const me = await volunteer.agent.get('/api/v1/auth/me').expect(200);
    expect(me.body.data.roles).toEqual([{ key: 'volunteer', editionId: edition.id }]);

    const pending = await organizer.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ email: 'second@example.org', role: 'volunteer', editionId: edition.id })
      .expect(201);
    const again = await organizer.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ email: 'second@example.org', role: 'volunteer', editionId: edition.id })
      .expect(409);
    expect(again.body.code).toBe('INVITATION_PENDING');
    expect(JSON.stringify(again.body)).not.toContain(pending.body.data.invitationToken);
  });
});
