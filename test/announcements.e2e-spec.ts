import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AnnouncementsRepository } from '../src/announcements/announcements.repository.js';
import { MemoryAnnouncementsRepository } from '../src/announcements/memory-announcements.repository.js';
import { AppModule } from '../src/app.module.js';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { signDevIdToken } from '../src/auth/google-id-token.js';
import { MemoryAuthRepository } from '../src/auth/memory-auth.repository.js';
import { DEV_ID_TOKEN_SECRET } from '../src/config/env.js';
import { MemoryDatabase } from '../src/database/memory-database.js';

function configureEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.BOOTSTRAP_TOKEN = 'test-bootstrap-token-value';
  process.env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT = 'admin-google-subject';
  process.env.AUTH_DEV_ID_TOKEN_SECRET = DEV_ID_TOKEN_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.DATABASE_URL;
  delete process.env.SESSION_COOKIE_SECURE;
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

describe('Announcements HTTP', () => {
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
      .overrideProvider(AnnouncementsRepository)
      .useValue(new MemoryAnnouncementsRepository(database))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return { database, server: app.getHttpServer() as Server };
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

  async function signInParticipant(server: Server): Promise<Session> {
    const agent = request.agent(server);
    const idToken = await signDevIdToken({ sub: 'athlete-subject', email: 'athlete@example.org' }, DEV_ID_TOKEN_SECRET);
    const response = await agent.post('/api/v1/auth/google').send({ idToken }).expect(200);
    return { agent, csrf: cookieValue(response.headers['set-cookie'], 'sangam_csrf') };
  }

  it('lets the administrator post, toggle, and delete while anyone reads the active list', async () => {
    const { database, server } = await start();
    const admin = await bootstrapAdmin(server);
    const anonymous = request(server);

    const empty = await anonymous.get('/api/v1/announcements/active').expect(200);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(empty.body).toEqual({ data: [] });

    const created = await admin.agent
      .post('/api/v1/admin/announcements')
      .set('X-CSRF-Token', admin.csrf)
      .send({ message: '  Registration closes on Friday  ' })
      .expect(201);
    const id = created.body.data.id as string;
    expect(created.body.data).toMatchObject({ message: 'Registration closes on Friday', status: 'active', isActive: true });

    const active = await anonymous.get('/api/v1/announcements/active').expect(200);
    expect(active.body.data).toEqual([
      { id, message: 'Registration closes on Friday', expiresAt: null, createdAt: expect.any(String) },
    ]);

    const toggled = await admin.agent
      .patch(`/api/v1/admin/announcements/${id}`)
      .set('X-CSRF-Token', admin.csrf)
      .send({ isActive: false })
      .expect(200);
    expect(toggled.body.data.status).toBe('inactive');
    expect((await anonymous.get('/api/v1/announcements/active').expect(200)).body.data).toEqual([]);

    const listed = await admin.agent.get('/api/v1/admin/announcements').expect(200);
    expect(listed.body.data.map((row: { id: string; status: string }) => [row.id, row.status])).toEqual([[id, 'inactive']]);

    await admin.agent.delete(`/api/v1/admin/announcements/${id}`).set('X-CSRF-Token', admin.csrf).expect(204);
    await admin.agent.delete(`/api/v1/admin/announcements/${id}`).set('X-CSRF-Token', admin.csrf).expect(404);
    expect(database.auditActions()).toEqual(['announcement.created', 'announcement.updated', 'announcement.deleted']);
  });

  it('validates input and requires CSRF on writes', async () => {
    const { server } = await start();
    const admin = await bootstrapAdmin(server);

    await admin.agent.post('/api/v1/admin/announcements').send({ message: 'x' }).expect(403);
    const tooLong = await admin.agent
      .post('/api/v1/admin/announcements')
      .set('X-CSRF-Token', admin.csrf)
      .send({ message: 'a'.repeat(281) })
      .expect(400);
    expect(tooLong.body.errors[0]).toMatchObject({ field: 'message', code: 'OUT_OF_RANGE' });
    const past = await admin.agent
      .post('/api/v1/admin/announcements')
      .set('X-CSRF-Token', admin.csrf)
      .send({ message: 'x', expiresAt: '2020-01-01T00:00:00Z' })
      .expect(422);
    expect(past.body.code).toBe('DOMAIN_RULE_VIOLATION');
    await admin.agent
      .patch('/api/v1/admin/announcements/not-a-uuid')
      .set('X-CSRF-Token', admin.csrf)
      .send({ isActive: false })
      .expect(400);
  });

  it('keeps the admin routes from visitors and participants', async () => {
    const { server } = await start();
    const anonymous = request(server);
    await anonymous.get('/api/v1/admin/announcements').expect(401);
    await anonymous.post('/api/v1/admin/announcements').send({ message: 'x' }).expect(401);

    const athlete = await signInParticipant(server);
    await athlete.agent.get('/api/v1/admin/announcements').expect(403);
    await athlete.agent.post('/api/v1/admin/announcements').set('X-CSRF-Token', athlete.csrf).send({ message: 'x' }).expect(403);
    await athlete.agent.get('/api/v1/announcements/active').expect(200);
  });
});
