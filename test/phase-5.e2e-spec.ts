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
import { CompetitionRepository } from '../src/competition/competition.repository.js';
import { MemoryCompetitionRepository } from '../src/competition/memory-competition.repository.js';
import { DEV_ID_TOKEN_SECRET } from '../src/config/env.js';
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
import { QrRepository } from '../src/qr/qr.repository.js';
import { MemoryRegistrationsRepository } from '../src/registrations/memory-registrations.repository.js';
import { RegistrationsRepository } from '../src/registrations/registrations.repository.js';
import { MemoryScannerRepository } from '../src/scanner/memory-scanner.repository.js';
import { ScannerRepository } from '../src/scanner/scanner.repository.js';
import { MemoryVolunteersRepository } from '../src/volunteers/memory-volunteers.repository.js';
import { VolunteersRepository } from '../src/volunteers/volunteers.repository.js';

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

interface Session {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
}

describe('Phase 5 HTTP: schedules, results, and leaderboards', () => {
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
      .overrideProvider(CompetitionRepository)
      .useValue(new MemoryCompetitionRepository(database))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return app.getHttpServer();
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

  async function invite(server: unknown, inviter: Session, role: 'organizer' | 'volunteer', editionId: string, name: string) {
    const email = `${name}@example.org`;
    const invited = await inviter.agent
      .post('/api/v1/organizer/invitations')
      .set('X-CSRF-Token', inviter.csrf)
      .send({ email, role, editionId })
      .expect(201);
    return signIn(server, `${name}-sub`, email, invited.body.data.invitationToken);
  }

  async function openMeet() {
    const server = await start();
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
    const volunteer = await invite(server, organizer, 'volunteer', edition.id, 'scan');
    for (const key of ['athletics', 'cricket']) {
      const event = edition.events.find((item) => item.key === key);
      await organizer.agent
        .patch(`/api/v1/organizer/events/${event?.id}`)
        .set('X-CSRF-Token', organizer.csrf)
        .send({ status: 'published', expectedStatus: 'draft' })
        .expect(200);
    }
    return { server, admin, organizer, volunteer, editionId: edition.id, athleticsId: edition.events.find((item) => item.key === 'athletics')!.id };
  }

  it('rejects unknown fields and callers who cannot manage the edition', async () => {
    const { server, admin, organizer, volunteer, editionId } = await openMeet();
    const unknown = await organizer.agent
      .post('/api/v1/organizer/venues')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue', note: 'nope' })
      .expect(400);
    expect(unknown.body.errors).toEqual([{ field: 'note', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' }]);

    const unknownQuery = await request(server as Parameters<typeof request>[0])
      .get(`/api/v1/editions/${editionId}/schedules`)
      .query({ sort: 'points' })
      .expect(400);
    expect(unknownQuery.body.errors[0]).toMatchObject({ field: 'sort', code: 'UNKNOWN_FIELD' });

    await volunteer.agent
      .post('/api/v1/organizer/venues')
      .set('X-CSRF-Token', volunteer.csrf)
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' })
      .expect(403);
    await admin.agent
      .post('/api/v1/organizer/venues')
      .set('X-CSRF-Token', admin.csrf)
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' })
      .expect(403);
    await request(server as Parameters<typeof request>[0])
      .post('/api/v1/organizer/venues')
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' })
      .expect(401);
    await organizer.agent
      .post('/api/v1/organizer/venues')
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' })
      .expect(403);
  });

  it('publishes a schedule, finalizes results, and returns a stable leaderboard', async () => {
    const { server, organizer, editionId, athleticsId } = await openMeet();
    const venue = await organizer.agent
      .post('/api/v1/organizer/venues')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' })
      .expect(201);
    const court = await organizer.agent
      .post('/api/v1/organizer/venues')
      .set('X-CSRF-Token', organizer.csrf)
      .send({ editionId, venueKey: 'court-1', displayName: 'Court 1', kind: 'court', parentVenueId: venue.body.data.venueId })
      .expect(201);
    const schedule = await organizer.agent
      .post(`/api/v1/organizer/events/${athleticsId}/schedules`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({
        scheduleKey: 'heat-1',
        title: 'Heat 1',
        startsAt: '2026-12-20T09:00:00+05:30',
        endsAt: '2026-12-20T11:00:00+05:30',
        venueId: court.body.data.venueId,
      })
      .expect(201);
    expect(schedule.body.data).toMatchObject({ status: 'draft', version: 1 });
    const hidden = await request(server as Parameters<typeof request>[0]).get(`/api/v1/editions/${editionId}/schedules`).expect(200);
    expect(hidden.body.data.schedules).toEqual([]);

    await organizer.agent
      .patch(`/api/v1/organizer/schedules/${schedule.body.data.scheduleId}`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 1, status: 'published' })
      .expect(200);
    const visible = await request(server as Parameters<typeof request>[0]).get(`/api/v1/editions/${editionId}/schedules`).expect(200);
    expect(visible.body.data.schedules).toMatchObject([{ scheduleKey: 'heat-1', status: 'published', venue: { kind: 'court' } }]);

    const sides = [
      { fixtureKey: 'ath-1', matchNumber: 1, sideAInstitution: 'City School', sideBInstitution: 'River Club' },
      { fixtureKey: 'ath-2', matchNumber: 2, sideAInstitution: 'Hill Academy', sideBInstitution: 'River Club' },
    ];
    const fixtureIds: string[] = [];
    for (const side of sides) {
      const created = await organizer.agent
        .post(`/api/v1/organizer/events/${athleticsId}/fixtures`)
        .set('X-CSRF-Token', organizer.csrf)
        .send({
          fixtureKey: side.fixtureKey,
          roundLabel: 'Pool',
          matchNumber: side.matchNumber,
          sideAName: 'A',
          sideBName: 'B',
          sideAInstitution: side.sideAInstitution,
          sideBInstitution: side.sideBInstitution,
          scheduleId: schedule.body.data.scheduleId,
        })
        .expect(201);
      fixtureIds.push(created.body.data.fixtureId as string);
    }
    const unknownScore = await organizer.agent
      .post(`/api/v1/organizer/fixtures/${fixtureIds[0]}/results`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true, winner: 'a' })
      .expect(400);
    expect(unknownScore.body.errors[0]).toMatchObject({ field: 'winner', code: 'UNKNOWN_FIELD' });

    const provisional = await organizer.agent
      .post(`/api/v1/organizer/fixtures/${fixtureIds[0]}/results`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: false })
      .expect(200);
    expect(provisional.body.data).toMatchObject({ status: 'in_progress', version: 2, standings: null });
    const empty = await request(server as Parameters<typeof request>[0])
      .get(`/api/v1/editions/${editionId}/leaderboards/events/${athleticsId}`)
      .expect(200);
    expect(empty.body.data.rankings).toEqual([]);

    await organizer.agent
      .post(`/api/v1/organizer/fixtures/${fixtureIds[0]}/results`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true })
      .expect(409);
    await organizer.agent
      .post(`/api/v1/organizer/fixtures/${fixtureIds[0]}/results`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 2, scoreA: 2, scoreB: 0, finalize: true })
      .expect(200);
    await organizer.agent
      .post(`/api/v1/organizer/fixtures/${fixtureIds[1]}/results`)
      .set('X-CSRF-Token', organizer.csrf)
      .send({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true })
      .expect(200);

    const board = await request(server as Parameters<typeof request>[0])
      .get(`/api/v1/editions/${editionId}/leaderboards/events/${athleticsId}`)
      .expect(200);
    expect(board.body.data.rankings.map((row: { rank: number; institutionName: string; points: number }) => [row.rank, row.institutionName, row.points])).toEqual([
      [1, 'City School', 3],
      [1, 'Hill Academy', 3],
      [3, 'River Club', 0],
    ]);
    const overall = await request(server as Parameters<typeof request>[0]).get(`/api/v1/editions/${editionId}/leaderboards`).expect(200);
    expect(overall.body.data.rankings[0]).toMatchObject({ rank: 1, points: 3 });
    const sport = await request(server as Parameters<typeof request>[0])
      .get(`/api/v1/editions/${editionId}/leaderboards/sports/athletics`)
      .expect(200);
    expect(sport.body.data.rankings).toHaveLength(3);
    await request(server as Parameters<typeof request>[0]).get(`/api/v1/editions/${editionId}/leaderboards/sports/not-a-sport`).expect(404);
  });
});
