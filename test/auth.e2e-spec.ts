import type { INestApplication } from '@nestjs/common';
import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../src/auth/auth.module.js';
import { RequirePermissions, Roles } from '../src/auth/auth.decorators.js';
import { AuthGuard, PermissionsGuard, RolesGuard } from '../src/auth/auth.guard.js';
import { AuthRepository } from '../src/auth/auth.repository.js';
import { signDevIdToken } from '../src/auth/google-id-token.js';
import { MemoryAuthRepository } from '../src/auth/memory-auth.repository.js';
import { AppModule } from '../src/app.module.js';
import { DEV_ID_TOKEN_SECRET } from '../src/config/env.js';

@Controller('api/v1/probe')
class AccessProbeController {
  @Get('admin')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('admin')
  admin(): { data: { ok: true } } {
    return { data: { ok: true } };
  }

  @Get('scanner')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('scanner')
  scanner(): { data: { ok: true } } {
    return { data: { ok: true } };
  }

  @Get('system')
  @UseGuards(AuthGuard, PermissionsGuard)
  @RequirePermissions('system.manage')
  system(): { data: { ok: true } } {
    return { data: { ok: true } };
  }
}

@Module({
  imports: [AuthModule],
  controllers: [AccessProbeController],
})
class AccessProbeModule {}

function configureEnv(): void {
  process.env.NODE_ENV = 'test';
  process.env.BOOTSTRAP_TOKEN = 'test-bootstrap-token-value';
  process.env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT = 'admin-google-subject';
  process.env.AUTH_DEV_ID_TOKEN_SECRET = DEV_ID_TOKEN_SECRET;
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.DATABASE_URL;
  delete process.env.SESSION_COOKIE_SECURE;
}

async function sign(sub: string, email: string): Promise<string> {
  return signDevIdToken({ sub, email }, DEV_ID_TOKEN_SECRET);
}

function cookieValue(setCookie: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const row = list.find((item) => item.startsWith(`${name}=`));
  if (!row) throw new Error(`missing ${name} cookie`);
  return row.split(';')[0]?.slice(name.length + 1) ?? '';
}

describe('auth HTTP', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(memory = new MemoryAuthRepository()): Promise<MemoryAuthRepository> {
    configureEnv();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, AccessProbeModule],
    })
      .overrideProvider(AuthRepository)
      .useValue(memory)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return memory;
  }

  it('rejects unknown fields without echoing the value', async () => {
    await start();
    const response = await request(app!.getHttpServer())
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: 'x'.repeat(30), extra: 'leak-marker-9f3a' })
      .expect(400);

    expect(response.body.code).toBe('VALIDATION_ERROR');
    expect(response.body.errors).toEqual([
      { field: 'extra', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' },
    ]);
    expect(JSON.stringify(response.body)).not.toContain('leak-marker-9f3a');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['x-request-id']).toMatch(/^req_/);

    const login = await request(app!.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: 'x'.repeat(30), role: 'admin' })
      .expect(400);
    expect(login.body.errors[0]).toMatchObject({ field: 'role', code: 'UNKNOWN_FIELD' });
  });

  it('rejects unauthenticated and unauthorized callers', async () => {
    await start();
    const me = await request(app!.getHttpServer()).get('/api/v1/auth/me').expect(401);
    expect(me.body).toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
      instance: '/api/v1/auth/me',
      errors: [],
    });
    expect(me.body.detail).not.toMatch(/select|token/i);

    await request(app!.getHttpServer()).get('/api/v1/probe/admin').expect(401);

    const athlete = request.agent(app!.getHttpServer());
    await athlete
      .post('/api/v1/auth/google')
      .send({ idToken: await sign('athlete-sub', 'athlete@example.org') })
      .expect(200);
    await athlete.get('/api/v1/probe/admin').expect(403);
    await athlete.get('/api/v1/probe/scanner').expect(403);
    const system = await athlete.get('/api/v1/probe/system').expect(403);
    expect(system.body.code).toBe('FORBIDDEN');
  });

  it('claims the initial admin, then signs staff in only with a provisioned invitation', async () => {
    const memory = await start();
    const adminToken = await sign('admin-google-subject', 'admin@example.org');
    const claimed = await request(app!.getHttpServer())
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: adminToken })
      .expect(201);

    expect(claimed.body.data.roles).toEqual([{ key: 'system_administrator', editionId: null }]);
    expect(JSON.stringify(claimed.body)).not.toContain(adminToken);
    const session = cookieValue(claimed.headers['set-cookie'], 'sangam_session');
    const csrf = cookieValue(claimed.headers['set-cookie'], 'sangam_csrf');
    expect(csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(claimed.body)).not.toContain(session);

    const admin = request.agent(app!.getHttpServer());
    await admin
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'test-bootstrap-token-value')
      .send({ idToken: adminToken })
      .expect(409);
    await admin.get('/api/v1/probe/admin').expect(401);

    const signedIn = request.agent(app!.getHttpServer());
    await signedIn
      .post('/api/v1/auth/google')
      .send({ idToken: adminToken })
      .expect(200);
    await signedIn.get('/api/v1/auth/me').expect(200);
    await signedIn.get('/api/v1/probe/admin').expect(200);
    await signedIn.get('/api/v1/probe/system').expect(200);

    await request(app!.getHttpServer())
      .post('/api/v1/auth/bootstrap')
      .set('X-Bootstrap-Token', 'wrong-bootstrap-token-value')
      .send({ idToken: await sign('admin-google-subject', 'admin@example.org') })
      .expect(403);

    memory.seedInvitation({
      email: 'scan@example.org',
      roleKey: 'volunteer',
      token: 'scanner-invitation-token-0001',
      editionId: '00000000-0000-4000-8000-0000000000bb',
    });
    const scanner = request.agent(app!.getHttpServer());
    const scannerToken = await sign('scanner-sub', 'scan@example.org');
    const scannerLogin = await scanner
      .post('/api/v1/auth/google')
      .send({ idToken: scannerToken, invitationToken: 'scanner-invitation-token-0001' })
      .expect(200);
    expect(scannerLogin.body.data.roles).toEqual([
      { key: 'volunteer', editionId: '00000000-0000-4000-8000-0000000000bb' },
    ]);
    await scanner.get('/api/v1/probe/scanner').expect(200);
    await scanner.get('/api/v1/probe/admin').expect(403);

    const live = request.agent(app!.getHttpServer());
    const liveLogin = await live.post('/api/v1/auth/google').send({ idToken: adminToken }).expect(200);
    const liveCsrf = cookieValue(liveLogin.headers['set-cookie'], 'sangam_csrf');
    const liveSession = cookieValue(liveLogin.headers['set-cookie'], 'sangam_session');
    await live.post('/api/v1/auth/sessions/refresh').send({}).expect(403);
    await live
      .post('/api/v1/auth/sessions/refresh')
      .set('X-CSRF-Token', liveCsrf)
      .send({ leftover: true })
      .expect(400);
    const rotation = await live
      .post('/api/v1/auth/sessions/refresh')
      .set('X-CSRF-Token', liveCsrf)
      .send({})
      .expect(200);
    expect(rotation.body.data.session.expiresAt).toEqual(expect.any(String));
    await request(app!.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Cookie', `sangam_session=${liveSession}`)
      .expect(401);
    const nextCsrf = cookieValue(rotation.headers['set-cookie'], 'sangam_csrf');
    await live.delete('/api/v1/auth/sessions/current').set('X-CSRF-Token', nextCsrf).expect(204);
    await live.get('/api/v1/auth/me').expect(401);
  });

  it('returns 503 when sign-in has no database', async () => {
    configureEnv();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    const response = await request(app.getHttpServer())
      .post('/api/v1/auth/google')
      .send({ idToken: await sign('athlete-sub', 'athlete@example.org') })
      .expect(503);

    expect(response.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toMatch(/SELECT|INSERT|DATABASE_URL/);
  });
});
