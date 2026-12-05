import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../database/database.service.js';
import { HealthService } from './health.service.js';

function fakeDatabase(isConfigured: boolean, reachable: boolean) {
  return {
    isConfigured,
    checkConnection: vi.fn().mockResolvedValue(reachable),
  } as unknown as DatabaseService & { checkConnection: ReturnType<typeof vi.fn> };
}

describe('HealthService', () => {
  it('reports ok without querying when no database is configured', async () => {
    const database = fakeDatabase(false, false);
    await expect(new HealthService(database).check()).resolves.toEqual({
      status: 'ok',
      database: 'not_configured',
    });
    expect(database.checkConnection).not.toHaveBeenCalled();
  });

  it('reports ok when the database answers', async () => {
    await expect(new HealthService(fakeDatabase(true, true)).check()).resolves.toEqual({
      status: 'ok',
      database: 'up',
    });
  });

  it('reports error when the database is unreachable', async () => {
    await expect(new HealthService(fakeDatabase(true, false)).check()).resolves.toEqual({
      status: 'error',
      database: 'down',
    });
  });
});
