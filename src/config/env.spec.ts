import { describe, expect, it } from 'vitest';
import { DEV_CORS_ORIGINS, DEV_ID_TOKEN_SECRET, DEV_QR_SIGNING_SECRET, validateEnv } from './env.js';

const PRODUCTION_QR_SECRET = 'production-qr-signing-secret-0123456789';

describe('validateEnv', () => {
  it('applies defaults when variables are absent', () => {
    expect(validateEnv({})).toEqual({
      NODE_ENV: 'development',
      PORT: 3001,
      DATABASE_URL: undefined,
      GOOGLE_CLIENT_ID: undefined,
      AUTH_DEV_ID_TOKEN_SECRET: DEV_ID_TOKEN_SECRET,
      BOOTSTRAP_TOKEN: undefined,
      BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: undefined,
      BOOTSTRAP_KEY: 'sangam-initial',
      SESSION_TTL_SECONDS: 1_209_600,
      SESSION_COOKIE_SECURE: false,
      INVITATION_TTL_SECONDS: 604_800,
      PUBLIC_REGISTRATION_ENABLED: true,
      QR_SIGNING_SECRET: DEV_QR_SIGNING_SECRET,
      CORS_ORIGINS: ['http://localhost:3000', 'http://localhost:5173'],
      TRUST_PROXY_HOPS: 0,
      RATE_LIMIT_REGISTRATION_IP_MAX: 30,
      RATE_LIMIT_REGISTRATION_EMAIL_MAX: 10,
      RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: 600,
      RATE_LIMIT_SCANNER_MAX: 120,
      RATE_LIMIT_SCANNER_WINDOW_SECONDS: 60,
    });
  });

  it('parses CORS_ORIGINS as a list of exact origins', () => {
    expect(validateEnv({ CORS_ORIGINS: ' http://localhost:3000 , https://sangam.example ,' }).CORS_ORIGINS).toEqual([
      'http://localhost:3000',
      'https://sangam.example',
    ]);
    expect(validateEnv({ CORS_ORIGINS: '' }).CORS_ORIGINS).toEqual(DEV_CORS_ORIGINS);
    for (const bad of ['*', 'https://sangam.example/', 'https://sangam.example/app', 'ftp://sangam.example', 'sangam.example']) {
      expect(() => validateEnv({ CORS_ORIGINS: bad })).toThrow(/CORS_ORIGINS/);
    }
  });

  it('sends no CORS policy in production unless https origins are listed', () => {
    const production = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://localhost/sangam',
      GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
      QR_SIGNING_SECRET: PRODUCTION_QR_SECRET,
    };
    expect(validateEnv(production).CORS_ORIGINS).toEqual([]);
    expect(validateEnv({ ...production, CORS_ORIGINS: 'https://sangam.example' }).CORS_ORIGINS).toEqual([
      'https://sangam.example',
    ]);
    expect(() => validateEnv({ ...production, CORS_ORIGINS: 'http://localhost:3000' })).toThrow(/CORS_ORIGINS/);
  });

  it('bounds the rate limits and proxy hop count', () => {
    expect(
      validateEnv({ RATE_LIMIT_SCANNER_MAX: '300', RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: '60', TRUST_PROXY_HOPS: '1' }),
    ).toMatchObject({ RATE_LIMIT_SCANNER_MAX: 300, RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: 60, TRUST_PROXY_HOPS: 1 });
    expect(() => validateEnv({ RATE_LIMIT_REGISTRATION_IP_MAX: '0' })).toThrow(/RATE_LIMIT_REGISTRATION_IP_MAX/);
    expect(() => validateEnv({ RATE_LIMIT_SCANNER_WINDOW_SECONDS: '7200' })).toThrow(/RATE_LIMIT_SCANNER_WINDOW_SECONDS/);
    expect(() => validateEnv({ TRUST_PROXY_HOPS: '-1' })).toThrow(/TRUST_PROXY_HOPS/);
  });

  it('requires a non-default QR signing secret in production without echoing it', () => {
    const production = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://localhost/sangam',
      GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
    };
    expect(() => validateEnv(production)).toThrow(/QR_SIGNING_SECRET/);
    expect(() => validateEnv({ ...production, QR_SIGNING_SECRET: DEV_QR_SIGNING_SECRET })).toThrow(/QR_SIGNING_SECRET/);
    expect(validateEnv({ ...production, QR_SIGNING_SECRET: PRODUCTION_QR_SECRET }).QR_SIGNING_SECRET).toBe(PRODUCTION_QR_SECRET);
    expect(() => validateEnv({ QR_SIGNING_SECRET: 'too-short-secret' })).toThrow(/QR_SIGNING_SECRET/);
    expect(() => validateEnv({ QR_SIGNING_SECRET: 'too-short-secret' })).not.toThrow(/too-short-secret/);
  });

  it('keeps public registration closed in production unless enabled', () => {
    const production = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://localhost/sangam',
      GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
      QR_SIGNING_SECRET: PRODUCTION_QR_SECRET,
    };
    expect(validateEnv(production).PUBLIC_REGISTRATION_ENABLED).toBe(false);
    expect(validateEnv({ ...production, PUBLIC_REGISTRATION_ENABLED: 'true' }).PUBLIC_REGISTRATION_ENABLED).toBe(true);
    expect(() => validateEnv({ PUBLIC_REGISTRATION_ENABLED: 'yes' })).toThrow(/PUBLIC_REGISTRATION_ENABLED/);
  });

  it('bounds the invitation lifetime', () => {
    expect(validateEnv({ INVITATION_TTL_SECONDS: '86400' }).INVITATION_TTL_SECONDS).toBe(86_400);
    expect(() => validateEnv({ INVITATION_TTL_SECONDS: '60' })).toThrow(/INVITATION_TTL_SECONDS/);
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

  it('requires DATABASE_URL and GOOGLE_CLIENT_ID in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/DATABASE_URL/);
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(/GOOGLE_CLIENT_ID/);
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://localhost/sangam',
        GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
        QR_SIGNING_SECRET: PRODUCTION_QR_SECRET,
      }),
    ).not.toThrow();
  });

  it('rejects the dev ID-token secret and insecure cookies in production', () => {
    const production = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://localhost/sangam',
      GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
      QR_SIGNING_SECRET: PRODUCTION_QR_SECRET,
    };
    expect(() => validateEnv({ ...production, AUTH_DEV_ID_TOKEN_SECRET: 'local-dev-secret-value' })).toThrow(
      /AUTH_DEV_ID_TOKEN_SECRET/,
    );
    expect(() => validateEnv({ ...production, AUTH_DEV_ID_TOKEN_SECRET: 'local-dev-secret-value' })).not.toThrow(
      /local-dev-secret-value/,
    );
    expect(() => validateEnv({ ...production, SESSION_COOKIE_SECURE: 'false' })).toThrow(/SESSION_COOKIE_SECURE/);
  });

  it('rejects a short bootstrap token without echoing it', () => {
    expect(() => validateEnv({ BOOTSTRAP_TOKEN: 's3cret' })).toThrow(/BOOTSTRAP_TOKEN/);
    expect(() => validateEnv({ BOOTSTRAP_TOKEN: 's3cret' })).not.toThrow(/s3cret/);
  });

  it('rejects the seed placeholder as the bootstrap subject override', () => {
    expect(() =>
      validateEnv({ BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: 'pending-out-of-band-provisioning' }),
    ).toThrow(/BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT/);
  });

  it('uses the dev ID-token verifier only when Google credentials are unset', () => {
    expect(validateEnv({ GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com' }).AUTH_DEV_ID_TOKEN_SECRET).toBeUndefined();
    expect(validateEnv({ NODE_ENV: 'test' }).AUTH_DEV_ID_TOKEN_SECRET).toBe(DEV_ID_TOKEN_SECRET);
    expect(validateEnv({ NODE_ENV: 'test' }).SESSION_COOKIE_SECURE).toBe(false);
    expect(
      validateEnv({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://localhost/sangam',
        GOOGLE_CLIENT_ID: 'sangam.apps.googleusercontent.com',
        QR_SIGNING_SECRET: PRODUCTION_QR_SECRET,
      }).SESSION_COOKIE_SECURE,
    ).toBe(true);
  });
});
