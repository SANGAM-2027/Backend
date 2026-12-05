import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

describe('validateEnv', () => {
  it('applies defaults when variables are absent', () => {
    expect(validateEnv({})).toEqual({ NODE_ENV: 'development', PORT: 3001, DATABASE_URL: undefined });
  });

  it('coerces PORT from a string', () => {
    expect(validateEnv({ PORT: '4000' }).PORT).toBe(4000);
  });

  it('treats an empty DATABASE_URL as unset', () => {
    expect(validateEnv({ DATABASE_URL: '' }).DATABASE_URL).toBeUndefined();
  });

  it('accepts postgres and postgresql URLs', () => {
    expect(validateEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/sangam' }).DATABASE_URL).toBe(
      'postgres://u:p@localhost:5432/sangam',
    );
    expect(validateEnv({ DATABASE_URL: 'postgresql://localhost/sangam' }).DATABASE_URL).toBe(
      'postgresql://localhost/sangam',
    );
  });

  it('rejects a non-postgres DATABASE_URL without echoing its value', () => {
    expect(() => validateEnv({ DATABASE_URL: 'mysql://user:s3cret@host/db' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ DATABASE_URL: 'mysql://user:s3cret@host/db' })).not.toThrow(/s3cret/);
  });

  it('rejects an out-of-range PORT', () => {
    expect(() => validateEnv({ PORT: '70000' })).toThrow(/PORT/);
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(() => validateEnv({ NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('requires DATABASE_URL in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL is required/);
    expect(() =>
      validateEnv({ NODE_ENV: 'production', DATABASE_URL: 'postgres://localhost/sangam' }),
    ).not.toThrow();
  });
});
