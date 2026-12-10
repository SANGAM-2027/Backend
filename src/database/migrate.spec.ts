import { describe, expect, it } from 'vitest';
import { applyEnvLines } from './migrate.js';

describe('applyEnvLines', () => {
  it('reads a quoted value and does not override an existing variable', () => {
    const env: NodeJS.ProcessEnv = { PORT: '3001' };
    applyEnvLines(
      `
      # local notes
      PORT=4000
      DATABASE_URL="postgresql://localhost/sangam"
      export NODE_ENV=test
      `,
      env,
    );
    expect(env.PORT).toBe('3001');
    expect(env.DATABASE_URL).toBe('postgresql://localhost/sangam');
    expect(env.NODE_ENV).toBe('test');
  });
});
