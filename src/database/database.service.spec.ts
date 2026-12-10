import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env.js';
import { DatabaseNotConfiguredError, DatabaseService } from './database.service.js';

describe('DatabaseService.transaction', () => {
  it('fails before opening a connection when DATABASE_URL is unset', async () => {
    const config = { get: () => undefined } as unknown as ConfigService<Env, true>;
    const database = new DatabaseService(config);
    await expect(database.transaction(async () => 'ok')).rejects.toBeInstanceOf(DatabaseNotConfiguredError);
  });
});
