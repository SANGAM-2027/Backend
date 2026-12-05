import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import type { Env } from '../src/config/env.js';
import { DatabaseService } from '../src/database/database.service.js';

describe('GET /health (e2e)', () => {
  let app: INestApplication | undefined;

  beforeAll(() => {
    delete process.env.DATABASE_URL;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('returns 200 and reports the database as not configured', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const response = await request(app.getHttpServer()).get('/health').expect(200);

    expect(response.body).toEqual({ status: 'ok', database: 'not_configured' });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('returns 503 without error details when the database is unreachable', async () => {
    const unreachable = {
      get: () => 'postgres://user:s3cret@127.0.0.1:1/sangam',
    } as unknown as ConfigService<Env, true>;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue(new DatabaseService(unreachable))
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    const response = await request(app.getHttpServer()).get('/health').expect(503);

    expect(response.body).toEqual({ status: 'error', database: 'down' });
    expect(JSON.stringify(response.body)).not.toMatch(/s3cret|ECONNREFUSED|127\.0\.0\.1/);
  });
});
