import { randomBytes, randomUUID } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { AuthGuard } from '../src/auth/auth.guard.js';
import type { AuthContext } from '../src/auth/auth.service.js';
import { unauthenticated } from '../src/http/api-problem.js';
import { configureHttpApp } from '../src/http/http-app.js';
import { RATE_LIMIT_SETTINGS, type RateLimitSettings } from '../src/rate-limit/rate-limit.settings.js';
import { REDEMPTION_CREATE, SCAN_VERIFY, ScannerService } from '../src/scanner/scanner.service.js';

const WEBSITE = 'http://localhost:3000';
const SCANNER = 'http://localhost:5173';
const CSRF = randomBytes(32).toString('base64url');

const tightLimits: RateLimitSettings = {
  registration: { ipMax: 3, emailMax: 2, windowMs: 600_000 },
  scanner: { max: 2, windowMs: 60_000 },
};

function websitePayload(email: string) {
  return {
    registrationType: 'individual',
    personal: { fullName: 'Asha Rao', email, phone: '+91 98765 43210', institution: 'City School', city: 'Pune', age: 19 },
    events: ['athletics'],
    emergencyContact: { name: 'Ravi Rao', relation: 'Parent', phone: '9876543210' },
    food: { preference: 'veg' },
    consent: { informationAccurate: true, medicalFitness: true, mediaConsent: true, dataProcessing: true },
  };
}

/** Stands in for the session lookup: `X-Test-User` names the signed-in volunteer. */
const fakeAuthGuard = {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ header(name: string): string | undefined; authContext?: AuthContext }>();
    const userId = req.header('x-test-user');
    if (!userId) throw unauthenticated();
    req.authContext = {
      sessionId: `session-${userId}`,
      userId,
      status: 'active',
      roles: [{ key: 'volunteer', editionId: null }],
      permissions: new Set([SCAN_VERIFY, REDEMPTION_CREATE]),
    };
    return true;
  },
};

const scannerStub = {
  verify: async () => ({ data: { result: 'valid', serverConfirmed: true } }),
  redeem: async () => ({ data: { result: 'redeemed', serverConfirmed: true } }),
};

describe('Phase 6 HTTP: CORS and rate limiting', () => {
  let app: NestExpressApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function start(limits?: RateLimitSettings) {
    delete process.env.DATABASE_URL;
    let builder = Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(AuthGuard)
      .useValue(fakeAuthGuard)
      .overrideProvider(ScannerService)
      .useValue(scannerStub);
    if (limits) builder = builder.overrideProvider(RATE_LIMIT_SETTINGS).useValue(limits);
    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    return app.getHttpServer();
  }

  function scan(server: unknown, path: '/api/v1/qr/verifications' | '/api/v1/food/redemptions', userId: string) {
    const clientEventId = randomUUID();
    const body = {
      entryChannel: 'manual',
      manualReference: 'SGM-2026-0001',
      clientEventId,
      clientScannedAt: new Date().toISOString(),
      ...(path === '/api/v1/qr/verifications' ? { purpose: 'identity_verify' } : { mealServiceId: randomUUID() }),
    };
    return request(server as Parameters<typeof request>[0])
      .post(path)
      .set('Origin', SCANNER)
      .set('X-Test-User', userId)
      .set('Cookie', `sangam_csrf=${CSRF}`)
      .set('X-CSRF-Token', CSRF)
      .set('Idempotency-Key', clientEventId)
      .send(body);
  }

  describe('CORS', () => {
    it('answers a preflight from a listed origin with credentials and the API headers', async () => {
      const server = await start();
      const response = await request(server)
        .options('/api/v1/food/redemptions')
        .set('Origin', SCANNER)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type,x-csrf-token,idempotency-key,authorization')
        .expect(204);

      expect(response.headers['access-control-allow-origin']).toBe(SCANNER);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(response.headers['access-control-allow-methods']).toContain('POST');
      const allowed = String(response.headers['access-control-allow-headers']).toLowerCase().split(',');
      expect(allowed).toEqual(expect.arrayContaining(['content-type', 'authorization', 'idempotency-key', 'x-csrf-token']));
      expect(response.headers['vary']).toMatch(/Origin/);
    });

    it('sends no allow-origin header to an unlisted origin, so the browser blocks the response', async () => {
      const server = await start();
      const preflight = await request(server)
        .options('/registrations')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'POST');
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();

      const lookalike = await request(server).get('/health').set('Origin', 'http://localhost:3000.evil.example').expect(200);
      expect(lookalike.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('lets the website read the request id on a credentialed response', async () => {
      const server = await start();
      const response = await request(server).get('/health').set('Origin', WEBSITE).expect(200);
      expect(response.headers['access-control-allow-origin']).toBe(WEBSITE);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      const exposed = String(response.headers['access-control-expose-headers']).split(',');
      expect(exposed).toEqual(expect.arrayContaining(['X-Request-Id', 'Retry-After', 'RateLimit-Remaining']));
    });
  });

  describe('POST /registrations rate limit', () => {
    it('returns a website-shaped 429 with Retry-After once the email bucket is used up', async () => {
      const server = await start(tightLimits);
      for (const email of ['athlete@example.org', 'ATHLETE@example.org']) {
        const response = await request(server).post('/registrations').set('Origin', WEBSITE).send(websitePayload(email));
        expect(response.status).not.toBe(429);
      }

      const limited = await request(server)
        .post('/registrations')
        .set('Origin', WEBSITE)
        .send(websitePayload(' Athlete@Example.org '))
        .expect(429);
      expect(limited.body).toEqual({ message: 'Too many registration attempts. Wait a few minutes and try again.' });
      expect(limited.headers['retry-after']).toBe('600');
      expect(limited.headers['ratelimit-limit']).toBe('2');
      expect(limited.headers['ratelimit-remaining']).toBe('0');
      expect(limited.headers['x-request-id']).toBeTruthy();
      // The website, a cross-origin caller in development, can read the 429.
      expect(limited.headers['access-control-allow-origin']).toBe(WEBSITE);
    });

    it('limits one address across different emails and invalid bodies', async () => {
      const server = await start(tightLimits);
      await request(server).post('/registrations').send({ junk: true }).expect(400);
      for (const email of ['a@example.org', 'b@example.org']) {
        expect((await request(server).post('/registrations').send(websitePayload(email))).status).not.toBe(429);
      }
      const limited = await request(server).post('/registrations').send(websitePayload('c@example.org')).expect(429);
      expect(limited.body).toEqual({ message: expect.any(String) });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    });
  });

  describe('scanner rate limits', () => {
    it('returns a RATE_LIMITED problem per volunteer account, not per shared venue address', async () => {
      const server = await start(tightLimits);
      for (let i = 0; i < 2; i += 1) {
        const ok = await scan(server, '/api/v1/qr/verifications', 'volunteer-1').expect(200);
        expect(ok.headers['ratelimit-limit']).toBe('2');
      }

      const limited = await scan(server, '/api/v1/qr/verifications', 'volunteer-1').expect(429);
      expect(limited.body).toEqual({
        type: 'https://api.sangam.example/problems/rate-limited',
        title: 'Too many requests',
        status: 429,
        code: 'RATE_LIMITED',
        detail: 'Wait a moment, then scan again.',
        instance: '/api/v1/qr/verifications',
        requestId: limited.headers['x-request-id'],
        errors: [],
        retryable: true,
      });
      expect(limited.headers['retry-after']).toBe('60');
      expect(limited.headers['access-control-allow-origin']).toBe(SCANNER);

      // Same network address, different counter volunteer.
      await scan(server, '/api/v1/qr/verifications', 'volunteer-2').expect(200);
      // Redemption has its own bucket.
      await scan(server, '/api/v1/food/redemptions', 'volunteer-1').expect(200);
      await scan(server, '/api/v1/food/redemptions', 'volunteer-1').expect(200);
      const redeemLimited = await scan(server, '/api/v1/food/redemptions', 'volunteer-1').expect(429);
      expect(redeemLimited.body).toMatchObject({ code: 'RATE_LIMITED', instance: '/api/v1/food/redemptions' });
    });

    it('checks the session and CSRF token before counting a scan', async () => {
      const server = await start(tightLimits);
      for (let i = 0; i < 3; i += 1) {
        await request(server).post('/api/v1/qr/verifications').send({}).expect(401);
        await request(server)
          .post('/api/v1/qr/verifications')
          .set('X-Test-User', 'volunteer-1')
          .send({})
          .expect(403);
      }
      await scan(server, '/api/v1/qr/verifications', 'volunteer-1').expect(200);
    });
  });
});
