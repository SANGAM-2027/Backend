import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { signDevIdToken } from '../src/auth/google-id-token.js';
import { MemoryAuthRepository } from '../src/auth/memory-auth.repository.js';
import { DEV_ID_TOKEN_SECRET } from '../src/config/env.js';
import { MemoryDatabase } from '../src/database/memory-database.js';
import { MemoryRegistrationAccessRepository } from '../src/registrations/memory-registration-access.repository.js';
import { MemoryRegistrationsRepository } from '../src/registrations/memory-registrations.repository.js';
import { RegistrationAccessRepository } from '../src/registrations/registration-access.repository.js';
import { RegistrationsRepository } from '../src/registrations/registrations.repository.js';

const DAY = 86_400_000;

function configureEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.BOOTSTRAP_TOKEN = 'test-bootstrap-token-value';
  process.env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT = 'admin-google-subject';
  process.env.AUTH_DEV_ID_TOKEN_SECRET = DEV_ID_TOKEN_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.DATABASE_URL;
  delete process.env.SESSION_COOKIE_SECURE;
  delete process.env.PUBLIC_REGISTRATION_ENABLED;
}

function cookieValue(setCookie: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const row = list.find((item) => item.startsWith(`${name}=`));
  if (!row) throw new Error(`missing ${name} cookie`);
  return row.split(';')[0]?.slice(name.length + 1) ?? '';
}

type Server = Parameters<typeof request>[0];

interface Session {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
}

const base = {
  personal: { fullName: 'Asha Rao', phone: '+91 98765 43210', institution: 'City School', city: 'Pune', age: 19 },
  accessibility: { needs: [] },
  emergencyContact: { name: 'Ravi Rao', relation: 'Parent', phone: '9876543210' },
  consent: { informationAccurate: true, medicalFitness: true, mediaConsent: false, dataProcessing: true },
};

function payload(type: 'individual' | 'team' | 'escort' | 'official' | 'volunteer') {
  const personal = { ...base.personal, email: `${type}@example.org` };
  switch (type) {
    case 'individual':
      return { ...base, personal, registrationType: type, disability: { category: 'visual' }, events: ['sprint'] };
    case 'team':
      return {
        ...base,
        personal,
        registrationType: type,
        disability: { category: 'locomotor' },
        events: ['sprint'],
        team: { name: 'Pune Rockets', members: [{ name: 'Kiran Shah', age: 17, disabilityCategory: '' }] },
      };
    case 'escort':
      return { ...base, personal, registrationType: type, events: [], accompanying: 'Asha Rao' };
    case 'official':
      return { ...base, personal, registrationType: type, events: ['sprint'] };
    case 'volunteer':
      return { ...base, personal, registrationType: type, events: [] };
  }
}

const ALL_TYPES = ['individual', 'team', 'escort', 'official', 'volunteer'] as const;

describe('Registration access HTTP', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start() {
    configureEnv();
    const database = new MemoryDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AuthRepository)
      .useValue(new MemoryAuthRepository())
      .overrideProvider(RegistrationsRepository)
      .useValue(new MemoryRegistrationsRepository(database))
      .overrideProvider(RegistrationAccessRepository)
      .useValue(new MemoryRegistrationAccessRepository(database))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    const editionId = database.seedEdition();
    const edition = database.state.editions.find((row) => row.id === editionId)!;
    edition.registrationOpensAt = new Date(Date.now() - DAY);
    edition.registrationClosesAt = new Date(Date.now() + DAY);
    database.state.events.push({
      id: randomUUID(),
      editionId,
      sportKey: 'athletics',
      key: 'sprint',
      displayName: 'Sprint',
      status: 'published',
      registrationOpensAt: null,
      registrationClosesAt: null,
      updatedAt: new Date(),
    });
    return { database, editionId, server: app.getHttpServer() as Server };
  }

  async function bootstrapAdmin(server: Server): Promise<Session> {
    const agent = request.agent(server);
    const response = await agent
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: await signDevIdToken({ sub: 'admin-google-subject', email: 'admin@example.org' }, DEV_ID_TOKEN_SECRET) })
      .expect(201);
    return { agent, csrf: cookieValue(response.headers['set-cookie'], 'sangam_csrf') };
  }

  async function openTypes(server: Server): Promise<string[]> {
    const response = await request(server).get('/api/v1/registration-access').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data.state).toBe('open');
    return response.body.data.types
      .filter((row: { open: boolean }) => row.open)
      .map((row: { registrationType: string }) => row.registrationType);
  }

  it('lets the administrator open every type, after which each one submits', async () => {
    const { database, editionId, server } = await start();
    const admin = await bootstrapAdmin(server);
    expect(await openTypes(server)).toEqual(['individual']);

    const blocked = await request(server).post('/registrations').send(payload('team')).expect(422);
    expect(blocked.body.message).toContain('not open right now');

    const view = await admin.agent.get(`/api/v1/admin/editions/${editionId}/registration-access`).expect(200);
    expect(view.body.data).toMatchObject({ editionId, windowOpen: true, publicRegistrationEnabled: true });
    expect(view.body.data.types.map((row: { registrationType: string; isOpen: boolean }) => [row.registrationType, row.isOpen])).toEqual([
      ['individual', true],
      ['team', false],
      ['escort', false],
      ['official', false],
      ['volunteer', false],
    ]);

    await admin.agent.patch(`/api/v1/admin/editions/${editionId}/registration-access`).send({ all: true }).expect(403);
    const opened = await admin.agent
      .patch(`/api/v1/admin/editions/${editionId}/registration-access`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ all: true })
      .expect(200);
    expect(opened.body.data.types.every((row: { isOpen: boolean }) => row.isOpen)).toBe(true);
    expect(await openTypes(server)).toEqual([...ALL_TYPES]);

    for (const type of ALL_TYPES) {
      const response = await request(server).post('/registrations').send(payload(type));
      expect([type, response.status]).toEqual([type, 201]);
    }
    expect(database.state.registrations.map((row) => row.registrationType)).toEqual([...ALL_TYPES]);
    expect(database.state.teamMembers.map((row) => row.name)).toEqual(['Kiran Shah']);

    await admin.agent
      .patch(`/api/v1/admin/editions/${editionId}/registration-access`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ types: { team: false } })
      .expect(200);
    expect(await openTypes(server)).toEqual(['individual', 'escort', 'official', 'volunteer']);
    await request(server).post('/registrations').send({ ...payload('team'), personal: { ...base.personal, email: 'b@example.org' } }).expect(422);

    expect(database.auditActions().filter((action) => action === 'registration_access.updated')).toHaveLength(2);
  });

  it('validates the body and edition, and keeps the admin routes from visitors and participants', async () => {
    const { editionId, server } = await start();
    const admin = await bootstrapAdmin(server);
    const path = `/api/v1/admin/editions/${editionId}/registration-access`;

    for (const body of [{}, { all: true, types: { team: true } }, { types: { referee: true } }]) {
      await admin.agent.patch(path).set('X-CSRF-Token', admin.csrf).send(body).expect(400);
    }
    await admin.agent.get(`/api/v1/admin/editions/${randomUUID()}/registration-access`).expect(404);
    await admin.agent.get('/api/v1/admin/editions/not-a-uuid/registration-access').expect(400);

    await request(server).get(path).expect(401);
    await request(server).patch(path).send({ all: true }).expect(401);

    const athlete = request.agent(server);
    const signedIn = await athlete
      .post('/api/v1/auth/google')
      .send({ idToken: await signDevIdToken({ sub: 'athlete-subject', email: 'athlete@example.org' }, DEV_ID_TOKEN_SECRET) })
      .expect(200);
    await athlete.get(path).expect(403);
    await athlete
      .patch(path)
      .set('X-CSRF-Token', cookieValue(signedIn.headers['set-cookie'], 'sangam_csrf'))
      .send({ all: true })
      .expect(403);
  });
});
