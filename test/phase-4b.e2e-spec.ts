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
import { DEV_ID_TOKEN_SECRET, DEV_QR_SIGNING_SECRET } from '../src/config/env.js';
import { MemoryDatabase } from '../src/database/memory-database.js';
import { EditionsRepository } from '../src/editions/editions.repository.js';
import { MemoryEditionsRepository } from '../src/editions/memory-editions.repository.js';
import { EligibilityRepository } from '../src/eligibility/eligibility.repository.js';
import { MemoryEligibilityRepository } from '../src/eligibility/memory-eligibility.repository.js';
import { InvitationsRepository } from '../src/invitations/invitations.repository.js';
import { MemoryInvitationsRepository } from '../src/invitations/memory-invitations.repository.js';
import { MealsRepository } from '../src/meals/meals.repository.js';
import { MemoryMealsRepository } from '../src/meals/memory-meals.repository.js';
import { MemoryQrRepository } from '../src/qr/memory-qr.repository.js';
import { QrKeyring } from '../src/qr/qr-keyring.js';
import { QrRepository } from '../src/qr/qr.repository.js';
import { MemoryRegistrationsRepository } from '../src/registrations/memory-registrations.repository.js';
import { RegistrationsRepository } from '../src/registrations/registrations.repository.js';
import { MemoryScannerRepository } from '../src/scanner/memory-scanner.repository.js';
import { ScannerRepository } from '../src/scanner/scanner.repository.js';
import { MemoryVolunteersRepository } from '../src/volunteers/memory-volunteers.repository.js';
import { VolunteersRepository } from '../src/volunteers/volunteers.repository.js';

const DAY = 86_400_000;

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
  delete process.env.QR_SIGNING_SECRET;
}

function cookieValue(setCookie: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const row = list.find((item) => item.startsWith(`${name}=`));
  if (!row) throw new Error(`missing ${name} cookie`);
  return row.split(';')[0]?.slice(name.length + 1) ?? '';
}

function websitePayload(email: string) {
  return {
    registrationType: 'individual',
    personal: { fullName: `Athlete ${email.split('@')[0]}`, email, phone: '+91 98765 43210', institution: 'City School', city: 'Pune', age: 19 },
    disability: { category: 'visual' },
    accessibility: { needs: ['screen-reader-material'] },
    events: ['athletics'],
    emergencyContact: { name: 'Ravi Rao', relation: 'Parent', phone: '9876543210' },
    food: { preference: 'veg' },
    consent: { informationAccurate: true, medicalFitness: true, mediaConsent: true, dataProcessing: true },
  };
}

interface Session {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
}

interface ListedRegistration {
  registrationId: string;
  participantId: string;
  registrationReference: string;
  sangamId: string | null;
  eligibility: string;
  qrCredentialStatus: string;
}

describe('Phase 4B HTTP: registration listing, QR credentials, meals, and scanning', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start() {
    configureEnv();
    const database = new MemoryDatabase();
    const auth = new MemoryAuthRepository({
      onVolunteerProfile: (row) => database.state.volunteerProfiles.push({ ...row, status: 'active' }),
      onRoleAssigned: (row) => database.state.roleAssignments.push(row),
    });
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
      .overrideProvider(QrRepository)
      .useValue(new MemoryQrRepository(database))
      .overrideProvider(MealsRepository)
      .useValue(new MemoryMealsRepository(database))
      .overrideProvider(VolunteersRepository)
      .useValue(new MemoryVolunteersRepository(database))
      .overrideProvider(ScannerRepository)
      .useValue(new MemoryScannerRepository(database))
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

  async function userIdOf(session: Session): Promise<string> {
    return (await session.agent.get('/api/v1/auth/me').expect(200)).body.data.userId as string;
  }

  async function invite(server: unknown, inviter: Session, role: 'organizer' | 'volunteer', editionId: string, name: string) {
    const email = `${name}@example.org`;
    const invited = await inviter.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', inviter.csrf)
      .send({ email, role, editionId })
      .expect(201);
    return signIn(server, `${name}-sub`, email, invited.body.data.invitationToken);
  }

  /** Admin, organizer, an open edition, and athletes registered through the website form. */
  async function eventDay(athletes: [string, string][] = [['one@example.org', 'individual'], ['two@example.org', 'individual']]) {
    const { database, server } = await start();
    const adminAgent = request.agent(server as Parameters<typeof request.agent>[0]);
    const boot = await adminAgent
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: await signDevIdToken({ sub: 'admin-google-subject', email: 'admin@example.org' }, DEV_ID_TOKEN_SECRET) })
      .expect(201);
    const admin: Session = { agent: adminAgent, csrf: cookieValue(boot.headers['set-cookie'], 'sangam_csrf') };
    const created = await admin.agent
      .post('/api/v1/admin/editions')
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ editionKey: '2026', displayName: 'Sangam 2026', timeZone: 'Asia/Kolkata', startsAt: '2026-12-20T09:00:00+05:30' })
      .expect(201);
    const edition = created.body.data as { id: string; events: { id: string; key: string }[] };
    const organizer = await invite(server, admin, 'organizer', edition.id, 'lead');
    const athletics = edition.events.find((event) => event.key === 'athletics')!;
    await organizer.agent
      .patch(`/api/v1/organizer/events/${athletics.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ status: 'published', expectedStatus: 'draft' })
      .expect(200);
    await organizer.agent
      .patch(`/api/v1/organizer/editions/${edition.id}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({
        status: 'active',
        registrationOpensAt: new Date(Date.now() - DAY).toISOString(),
        registrationClosesAt: new Date(Date.now() + DAY).toISOString(),
        version: 1,
      })
      .expect(200);
    for (const [email, type] of athletes) {
      await request(server as Parameters<typeof request>[0]).post('/registrations').send(websitePayload(email)).expect(201);
      // The website accepts individual registrations only, so other types are set on the stored row.
      database.state.registrations.at(-1)!.registrationType = type;
    }
    return { database, server, admin, organizer, editionId: edition.id };
  }

  async function listRegistrations(admin: Session, editionId: string, query = ''): Promise<ListedRegistration[]> {
    const response = await admin.agent.get(`/api/v1/organizer/editions/${editionId}/registrations${query}`).expect(200);
    return response.body.data;
  }

  /** The listing is ordered by its paging cursor (a random id), so restore the order the athletes registered in. */
  async function athletesInOrder(database: MemoryDatabase, admin: Session, editionId: string): Promise<ListedRegistration[]> {
    const submitted = database.state.registrations.map((row) => row.id);
    return (await listRegistrations(admin, editionId)).sort(
      (a, b) => submitted.indexOf(a.registrationId) - submitted.indexOf(b.registrationId),
    );
  }

  function approve(admin: Session, row: { registrationId: string; participantId: string }) {
    return admin.agent
      .post(`/api/v1/organizer/registrations/${row.registrationId}/participants/${row.participantId}/eligibility-decisions`)
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ decision: 'eligible', expectedStatus: 'pending' })
      .expect(200);
  }

  /** Organizer opens a lunch service with one counter. */
  async function openLunch(organizer: Session, editionId: string) {
    const service = await organizer.agent
      .post('/api/v1/organizer/meal-services')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, serviceKey: 'lunch-day-1', mealPeriod: 'lunch', serviceDate: '2026-12-20', locationName: 'Hall A' })
      .expect(201);
    const mealServiceId = service.body.data.mealServiceId as string;
    const station = await organizer.agent
      .post(`/api/v1/organizer/meal-services/${mealServiceId}/stations`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ stationCode: 'A-1', displayName: 'Counter A' })
      .expect(201);
    await organizer.agent
      .patch(`/api/v1/organizer/meal-services/${mealServiceId}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ status: 'open', expectedStatus: 'draft' })
      .expect(200);
    return { mealServiceId, stationId: station.body.data.stationId as string };
  }

  async function volunteerFor(
    server: unknown,
    organizer: Session,
    editionId: string,
    name: string,
    scope: { mealServiceId: string; stationId: string } | 'identity' | null,
  ): Promise<Session> {
    const volunteer = await invite(server, organizer, 'volunteer', editionId, name);
    if (scope === null) return volunteer;
    const listed = await organizer.agent.get(`/api/v1/organizer/volunteers?editionId=${editionId}`).expect(200);
    const userEmail = `${name}@example.org`;
    const profile = listed.body.data.find((row: { displayName: string }) => row.displayName === userEmail);
    await organizer.agent
      .post(`/api/v1/organizer/volunteers/${profile.volunteerId}/assignments`)
      .set('X-CSRF-Token', organizer.csrf)
      .send(
        scope === 'identity'
          ? { editionId, assignmentType: 'identity_verify' }
          : { editionId, assignmentType: 'food_distribution', ...scope },
      )
      .expect(201);
    return volunteer;
  }

  function scan(
    volunteer: Session,
    path: '/api/v1/qr/verifications' | '/api/v1/food/redemptions',
    body: Record<string, unknown>,
    clientEventId = randomUUID(),
    key = clientEventId,
  ) {
    const payload = {
      ...(path === '/api/v1/qr/verifications' ? { purpose: 'identity_verify' } : {}),
      clientEventId,
      clientScannedAt: new Date().toISOString(),
      ...body,
    };
    return volunteer.agent.post(path).set('X-CSRF-Token', volunteer.csrf).set('Idempotency-Key', key).send(payload);
  }

  it('lists registrations for the administrator only, with filters, paging, and ids for decisions', async () => {
    const { server, admin, organizer, editionId } = await eventDay([
      ['one@example.org', 'individual'],
      ['two@example.org', 'individual'],
      ['three@example.org', 'official'],
    ]);
    const all = await listRegistrations(admin, editionId);
    expect(all).toHaveLength(3);
    expect(all.every((row) => row.eligibility === 'pending' && row.sangamId === null && row.qrCredentialStatus === 'not_issued')).toBe(true);
    expect(JSON.stringify(all)).not.toMatch(/example\.org|98765/);

    const decided = await approve(admin, all[0]!);
    expect(decided.body.data).toMatchObject({ qrCredentialStatus: 'active', sangamId: 'SGM-2026-0001' });
    expect(await listRegistrations(admin, editionId, '?eligibility=eligible')).toEqual([
      expect.objectContaining({ participantId: all[0]!.participantId, sangamId: 'SGM-2026-0001', qrCredentialStatus: 'active' }),
    ]);
    expect(await listRegistrations(admin, editionId, '?eligibility=pending')).toHaveLength(2);
    expect(await listRegistrations(admin, editionId, '?registrationType=official')).toHaveLength(1);

    const page1 = await admin.agent.get(`/api/v1/organizer/editions/${editionId}/registrations?limit=2`).expect(200);
    expect(page1.headers['cache-control']).toBe('no-store');
    expect(page1.body.page).toMatchObject({ limit: 2, hasMore: true });
    const page2 = await admin.agent
      .get(`/api/v1/organizer/editions/${editionId}/registrations?limit=2&cursor=${page1.body.page.nextCursor}`)
      .expect(200);
    expect(page2.body.page.hasMore).toBe(false);
    expect([...page1.body.data, ...page2.body.data].map((row: ListedRegistration) => row.participantId).sort()).toEqual(
      all.map((row) => row.participantId).sort(),
    );

    const unknown = await admin.agent.get(`/api/v1/organizer/editions/${editionId}/registrations?email=one@example.org`).expect(400);
    expect(unknown.body.errors).toEqual([{ field: 'email', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' }]);
    await admin.agent.get(`/api/v1/organizer/editions/${randomUUID()}/registrations`).expect(404);

    const volunteer = await invite(server, organizer, 'volunteer', editionId, 'scan');
    const athlete = await signIn(server, 'athlete-sub', 'one@example.org');
    for (const caller of [organizer, volunteer, athlete]) {
      await caller.agent.get(`/api/v1/organizer/editions/${editionId}/registrations`).expect(403);
    }
    await request(server as Parameters<typeof request>[0]).get(`/api/v1/organizer/editions/${editionId}/registrations`).expect(401);
  });

  it('shows the eligible athlete a static signed QR token and backfills older approvals', async () => {
    const { database, server, admin, editionId } = await eventDay();
    const [first, second] = await athletesInOrder(database, admin, editionId);
    await approve(admin, first!);

    const athlete = await signIn(server, 'athlete-sub', 'one@example.org');
    const athleteId = await userIdOf(athlete);
    const notLinked = await athlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(403);
    expect(notLinked.body.code).toBe('PARTICIPANT_LINK_REQUIRED');
    database.seedAccountLink(athleteId, first!.participantId);

    const shown = await athlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(200);
    expect(shown.headers['cache-control']).toBe('no-store');
    const keyring = QrKeyring.forSecret(DEV_QR_SIGNING_SECRET);
    const credential = database.state.qrCredentials.find((row) => row.participantId === first!.participantId)!;
    expect(shown.body.data).toEqual({
      credentialId: credential.id,
      status: 'active',
      qrPayload: expect.stringMatching(new RegExp(`^v1\\.${credential.id}\\.[A-Za-z0-9_-]{43}$`)),
      issuedAt: expect.any(String),
    });
    expect(keyring.check(keyring.parse(shown.body.data.qrPayload)!, Buffer.from(credential.wrappedKeyHex, 'hex'))).toBe('valid');
    const again = await athlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(200);
    expect(again.body.data.qrPayload).toBe(shown.body.data.qrPayload);
    await athlete.agent.get('/api/v1/participants/me/qr-credentials/current?token=x').expect(400);

    const pendingAthlete = await signIn(server, 'pending-sub', 'two@example.org');
    database.seedAccountLink(await userIdOf(pendingAthlete), second!.participantId);
    const pending = await pendingAthlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(403);
    expect(pending.body.code).toBe('NOT_ELIGIBLE');

    // An approval recorded before credentials existed has no credential until the backfill runs.
    database.state.eligibility.find((row) => row.participantId === second!.participantId)!.status = 'eligible';
    const backfillPath = `/api/v1/admin/editions/${editionId}/qr-credentials/backfill`;
    const unknown = await admin.agent
      .post(backfillPath)
      .set('X-CSRF-Token', admin.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ includePending: true })
      .expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'includePending', code: 'UNKNOWN_FIELD' });
    const key = randomUUID();
    const filled = await admin.agent.post(backfillPath).set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', key).expect(200);
    expect(filled.body.data).toEqual({ editionId, issued: [{ participantId: second!.participantId, credentialId: expect.any(String) }], issuedCount: 1 });
    const replay = await admin.agent.post(backfillPath).set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', key).expect(200);
    expect(replay.body).toEqual(filled.body);
    await pendingAthlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(200);
    await athlete.agent.post(backfillPath).set('X-CSRF-Token', athlete.csrf).set('Idempotency-Key', randomUUID()).expect(403);
  });

  it('shows the athlete their own Sangam ID once eligible, and null before', async () => {
    const { database, server, admin, editionId } = await eventDay();
    const [first, second] = await athletesInOrder(database, admin, editionId);
    await approve(admin, first!);

    const athlete = await signIn(server, 'athlete-sub', 'one@example.org');
    const unlinked = await athlete.agent.get('/api/v1/participants/me/id').expect(403);
    expect(unlinked.body.code).toBe('PARTICIPANT_LINK_REQUIRED');
    database.seedAccountLink(await userIdOf(athlete), first!.participantId);

    const own = await athlete.agent.get('/api/v1/participants/me/id').expect(200);
    expect(own.headers['cache-control']).toBe('no-store');
    expect(own.body.data).toEqual({
      participantId: first!.participantId,
      sangamId: expect.stringMatching(/^SGM-\d{4}-\d{4,}$/),
      assignedAt: expect.any(String),
      status: 'assigned',
    });
    await athlete.agent.get(`/api/v1/participants/me/id?participantId=${second!.participantId}`).expect(403);
    await athlete.agent.get('/api/v1/participants/me/id?token=x').expect(400);

    const pendingAthlete = await signIn(server, 'pending-sub', 'two@example.org');
    database.seedAccountLink(await userIdOf(pendingAthlete), second!.participantId);
    const pending = await pendingAthlete.agent.get('/api/v1/participants/me/id').expect(200);
    expect(pending.body.data).toEqual({ participantId: second!.participantId, sangamId: null, assignedAt: null, status: 'not_assigned' });

    await admin.agent.get('/api/v1/participants/me/id').expect(403);
    await request(server as Parameters<typeof request>[0]).get('/api/v1/participants/me/id').expect(401);
  });

  it('issues meals only to eligible athletes, never to pending people or staff accounts', async () => {
    const { database, server, admin, organizer, editionId } = await eventDay([
      ['one@example.org', 'individual'],
      ['two@example.org', 'individual'],
      ['three@example.org', 'official'],
    ]);
    const [first, pending, official] = await athletesInOrder(database, admin, editionId);
    await approve(admin, first!);
    await approve(admin, official!);
    const { mealServiceId } = await openLunch(organizer, editionId);
    const volunteer = await invite(server, organizer, 'volunteer', editionId, 'scan');
    const staffIds = [await userIdOf(organizer), await userIdOf(volunteer), await userIdOf(admin)];
    const path = `/api/v1/organizer/meal-services/${mealServiceId}/entitlements`;

    const explicit = await organizer.agent
      .post(path)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ participants: [first!.participantId, pending!.participantId, ...staffIds].map((participantId) => ({ participantId, quantity: 1 })) })
      .expect(201);
    expect(explicit.body.data.created).toEqual([{ participantId: first!.participantId, entitlementIds: [expect.any(String)], status: 'active' }]);
    expect(explicit.body.data.skipped).toEqual(
      [pending!.participantId, ...staffIds].map((participantId) => ({ participantId, reason: 'not_eligible' })),
    );

    const ruleKey = randomUUID();
    const rule = await organizer.agent
      .post(path)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', ruleKey)
      .send({ rule: { allEligible: true } })
      .expect(201);
    expect(rule.body.data).toMatchObject({ createdCount: 1, skippedCount: 1 });
    expect(rule.body.data.created[0].participantId).toBe(official!.participantId);
    const replay = await organizer.agent.post(path).set('X-CSRF-Token', organizer.csrf).set('Idempotency-Key', ruleKey).send({ rule: { allEligible: true } }).expect(200);
    expect(replay.body).toEqual(rule.body);

    const holders = database.state.foodEntitlements.map((row) => row.participantId).sort();
    expect(holders).toEqual([first!.participantId, official!.participantId].sort());
    for (const id of [pending!.participantId, ...staffIds]) expect(holders).not.toContain(id);

    const quantity = await organizer.agent
      .post(path)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ participants: [{ participantId: first!.participantId, quantity: 2 }] })
      .expect(422);
    expect(quantity.body.code).toBe('QUANTITY_NOT_ALLOWED');
    const unknown = await organizer.agent
      .post(path)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ rule: { allEligible: true }, includeStaff: true })
      .expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'includeStaff', code: 'UNKNOWN_FIELD' });
    await admin.agent.post(path).set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', randomUUID()).send({ rule: { allEligible: true } }).expect(403);
    await volunteer.agent.post(path).set('X-CSRF-Token', volunteer.csrf).set('Idempotency-Key', randomUUID()).send({ rule: { allEligible: true } }).expect(403);

    const duplicateService = await organizer.agent
      .post('/api/v1/organizer/meal-services')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, serviceKey: 'lunch-again', mealPeriod: 'lunch', serviceDate: '2026-12-20' })
      .expect(409);
    expect(duplicateService.body.code).toBe('MEAL_SERVICE_EXISTS');
    const unknownService = await organizer.agent
      .post('/api/v1/organizer/meal-services')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, serviceKey: 'dinner', mealPeriod: 'dinner', serviceDate: '2026-12-20', quota: 3 })
      .expect(400);
    expect(unknownService.body.errors[0]).toMatchObject({ field: 'quota', code: 'UNKNOWN_FIELD' });
  });

  it('verifies QR codes at the scanner and serves each entitled athlete exactly once', async () => {
    const { database, server, admin, organizer, editionId } = await eventDay();
    const [first, pending] = await athletesInOrder(database, admin, editionId);
    await approve(admin, first!);
    const lunch = await openLunch(organizer, editionId);
    await organizer.agent
      .post(`/api/v1/organizer/meal-services/${lunch.mealServiceId}/entitlements`)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ rule: { allEligible: true } })
      .expect(201);
    const food = await volunteerFor(server, organizer, editionId, 'food', lunch);
    const gate = await volunteerFor(server, organizer, editionId, 'gate', 'identity');
    const idle = await volunteerFor(server, organizer, editionId, 'idle', null);

    const assignments = await food.agent.get('/api/v1/volunteers/me/assignments').expect(200);
    expect(assignments.body.data).toEqual([
      expect.objectContaining({ assignmentType: 'food_distribution', station: { id: lunch.stationId, displayName: 'Counter A' } }),
    ]);

    const athlete = await signIn(server, 'athlete-sub', 'one@example.org');
    database.seedAccountLink(await userIdOf(athlete), first!.participantId);
    const qr = async () => (await athlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(200)).body.data.qrPayload as string;

    const verified = await scan(gate, '/api/v1/qr/verifications', { entryChannel: 'qr', credentialToken: await qr() }).expect(200);
    expect(verified.body.data).toMatchObject({
      result: 'valid',
      participant: { displayName: 'Athlete one', sangamId: 'SGM-2026-0001' },
      serverConfirmed: true,
    });
    expect(Object.keys(verified.body.data.participant).sort()).toEqual(['displayName', 'sangamId']);
    const code = await qr();
    const [version, credentialId, mac] = code.split('.');
    const otherCredential = database.state.qrCredentials.find((row) => row.id !== credentialId)?.id ?? randomUUID();
    const forgedMac = Buffer.alloc(32, 9).toString('base64url');
    for (const forged of [`${version}.${credentialId}.${forgedMac}`, `${version}.${otherCredential}.${mac}`, `${code}.extra`]) {
      const result = await scan(gate, '/api/v1/qr/verifications', { entryChannel: 'qr', credentialToken: forged }).expect(200);
      expect(result.body.data).toMatchObject({ result: 'invalid', participant: null });
    }
    const pendingRef = database.state.registrations.find((row) => row.participantId === pending!.participantId)!.reference;
    expect(
      (await scan(gate, '/api/v1/qr/verifications', { entryChannel: 'manual', manualReference: pendingRef }).expect(200)).body.data,
    ).toMatchObject({ result: 'ineligible', participant: null });

    const eventId = randomUUID();
    const redemption = {
      entryChannel: 'qr',
      credentialToken: await qr(),
      mealServiceId: lunch.mealServiceId,
      clientEventId: eventId,
      clientScannedAt: new Date().toISOString(),
    };
    const send = () =>
      food.agent.post('/api/v1/food/redemptions').set('X-CSRF-Token', food.csrf).set('Idempotency-Key', eventId).send(redemption);
    const served = await send().expect(200);
    expect(served.body.data).toMatchObject({ result: 'redeemed', mealPeriod: 'lunch', serverConfirmed: true });
    // A retry after a lost response resends the same body and gets the original result back.
    expect((await send().expect(200)).body).toEqual(served.body);
    const reused = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'qr', credentialToken: await qr(), mealServiceId: lunch.mealServiceId }, eventId).expect(409);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const second = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'manual', manualReference: 'SGM-2026-0001', mealServiceId: lunch.mealServiceId }).expect(200);
    expect(second.body.data).toMatchObject({
      result: 'already_redeemed',
      redemptionId: served.body.data.redemptionId,
      redeemedAt: served.body.data.redeemedAt,
      stationName: 'Counter A',
      redeemedBySameVolunteer: true,
    });
    // The static token is the same on every screen, so a copy presented again is stopped by the meal lock.
    const copied = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'qr', credentialToken: code, mealServiceId: lunch.mealServiceId }).expect(200);
    expect(copied.body.data).toMatchObject({ result: 'already_redeemed', redemptionId: served.body.data.redemptionId });
    expect(database.state.foodRedemptions).toHaveLength(1);

    const pendingMeal = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'manual', manualReference: pendingRef, mealServiceId: lunch.mealServiceId }).expect(200);
    expect(pendingMeal.body.data).toMatchObject({ result: 'ineligible', redemptionId: null });

    const denied = await scan(idle, '/api/v1/food/redemptions', { entryChannel: 'qr', credentialToken: await qr(), mealServiceId: lunch.mealServiceId }).expect(403);
    expect(denied.body.code).toBe('ASSIGNMENT_REQUIRED');
    const gateAtCounter = await scan(gate, '/api/v1/food/redemptions', { entryChannel: 'qr', credentialToken: await qr(), mealServiceId: lunch.mealServiceId }).expect(403);
    expect(gateAtCounter.body.code).toBe('ASSIGNMENT_REQUIRED');
    expect(database.state.scanAttempts.filter((row) => row.result === 'denied')).toHaveLength(2);
    await scan(organizer, '/api/v1/food/redemptions', { entryChannel: 'qr', credentialToken: await qr(), mealServiceId: lunch.mealServiceId }).expect(403);

    const mismatch = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'manual', manualReference: 'SGM-2026-0001', mealServiceId: lunch.mealServiceId }, randomUUID(), randomUUID()).expect(400);
    expect(mismatch.body.errors[0]).toMatchObject({ field: 'Idempotency-Key' });
    const unknown = await scan(food, '/api/v1/food/redemptions', { entryChannel: 'manual', manualReference: 'SGM-2026-0001', mealServiceId: lunch.mealServiceId, quantity: 2 }).expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'quantity', code: 'UNKNOWN_FIELD' });
    const unknownVerify = await scan(gate, '/api/v1/qr/verifications', { entryChannel: 'manual', manualReference: 'SGM-2026-0001', participantId: first!.participantId }).expect(400);
    expect(unknownVerify.body.errors[0]).toMatchObject({ field: 'participantId', code: 'UNKNOWN_FIELD' });

    expect(JSON.stringify(database.state)).not.toContain(code);
    expect(database.state.foodRedemptions).toHaveLength(1);

    // Server-side revocation is what retires a static token.
    database.state.qrCredentials.find((row) => row.id === credentialId)!.revokedAt = new Date();
    const revoked = await scan(gate, '/api/v1/qr/verifications', { entryChannel: 'qr', credentialToken: code }).expect(200);
    expect(revoked.body.data).toMatchObject({ result: 'revoked', participant: null });
    await athlete.agent.get('/api/v1/participants/me/qr-credentials/current').expect(403);
  });

  it('serves concurrent scans of the same athlete only once', async () => {
    const { database, server, admin, organizer, editionId } = await eventDay([['one@example.org', 'individual']]);
    const [first] = await athletesInOrder(database, admin, editionId);
    await approve(admin, first!);
    const lunch = await openLunch(organizer, editionId);
    await organizer.agent
      .post(`/api/v1/organizer/meal-services/${lunch.mealServiceId}/entitlements`)
      .set('X-CSRF-Token', organizer.csrf)
      .set('Idempotency-Key', randomUUID())
      .send({ participants: [{ participantId: first!.participantId, quantity: 1 }] })
      .expect(201);
    const a = await volunteerFor(server, organizer, editionId, 'food-a', lunch);
    const b = await volunteerFor(server, organizer, editionId, 'food-b', lunch);
    const results = await Promise.all(
      [a, b, a, b].map((volunteer) =>
        scan(volunteer, '/api/v1/food/redemptions', { entryChannel: 'manual', manualReference: 'SGM-2026-0001', mealServiceId: lunch.mealServiceId }).expect(200),
      ),
    );
    expect(results.map((response) => response.body.data.result).sort()).toEqual(['already_redeemed', 'already_redeemed', 'already_redeemed', 'redeemed']);
    expect(database.state.foodRedemptions).toHaveLength(1);
  });

  it('lists only published events to anonymous visitors', async () => {
    const { server, editionId } = await eventDay([]);
    const anonymous = request(server as Parameters<typeof request>[0]);
    const listed = await anonymous.get(`/api/v1/events?editionId=${editionId}`).expect(200);
    expect(listed.headers['cache-control']).toBe('no-store');
    expect(listed.body).toEqual({
      data: [
        {
          id: expect.any(String),
          editionId,
          key: 'athletics',
          sportKey: 'athletics',
          displayName: 'Athletics',
          registrationOpensAt: null,
          registrationClosesAt: null,
        },
      ],
      page: { limit: 50, nextCursor: null, hasMore: false },
    });
    await anonymous.get(`/api/v1/events?editionId=${randomUUID()}`).expect(404);
    await anonymous.get('/api/v1/events').expect(400);
    const unknown = await anonymous.get(`/api/v1/events?editionId=${editionId}&status=draft`).expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'status', code: 'UNKNOWN_FIELD' });
  });

  it('lists meal services and their counters for the organizer of the edition only', async () => {
    const { database, server, admin, organizer, editionId } = await eventDay([]);
    const lunch = await openLunch(organizer, editionId);

    const services = await organizer.agent.get(`/api/v1/organizer/meal-services?editionId=${editionId}`).expect(200);
    expect(services.headers['cache-control']).toBe('no-store');
    expect(services.body).toEqual({
      data: [
        expect.objectContaining({
          mealServiceId: lunch.mealServiceId,
          editionId,
          serviceKey: 'lunch-day-1',
          mealPeriod: 'lunch',
          serviceDate: '2026-12-20',
          locationName: 'Hall A',
          status: 'open',
        }),
      ],
      page: { limit: 25, nextCursor: null, hasMore: false },
    });
    const stations = await organizer.agent.get(`/api/v1/organizer/meal-services/${lunch.mealServiceId}/stations`).expect(200);
    expect(stations.body).toEqual({
      data: [{ stationId: lunch.stationId, mealServiceId: lunch.mealServiceId, stationCode: 'A-1', displayName: 'Counter A', status: 'active' }],
      page: { limit: 25, nextCursor: null, hasMore: false },
    });

    await organizer.agent.get('/api/v1/organizer/meal-services').expect(400);
    const unknown = await organizer.agent.get(`/api/v1/organizer/meal-services?editionId=${editionId}&status=open`).expect(400);
    expect(unknown.body.errors[0]).toMatchObject({ field: 'status', code: 'UNKNOWN_FIELD' });
    await organizer.agent.get(`/api/v1/organizer/meal-services/not-a-uuid/stations`).expect(400);
    await organizer.agent.get(`/api/v1/organizer/meal-services/${randomUUID()}/stations`).expect(404);

    const otherEdition = database.seedEdition();
    const foreign = database.seedMealService(otherEdition).mealServiceId;
    await organizer.agent.get(`/api/v1/organizer/meal-services?editionId=${otherEdition}`).expect(403);
    await organizer.agent.get(`/api/v1/organizer/meal-services/${foreign}/stations`).expect(404);

    await admin.agent.get(`/api/v1/organizer/meal-services?editionId=${editionId}`).expect(403);
    const volunteer = await volunteerFor(server, organizer, editionId, 'food-list', lunch);
    await volunteer.agent.get(`/api/v1/organizer/meal-services/${lunch.mealServiceId}/stations`).expect(403);
    await request(server as Parameters<typeof request>[0]).get(`/api/v1/organizer/meal-services?editionId=${editionId}`).expect(401);
  });
});
