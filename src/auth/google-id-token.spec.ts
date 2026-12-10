import { describe, expect, it } from 'vitest';
import { DEV_ID_TOKEN_SECRET } from '../config/env.js';
import {
  DEV_GOOGLE_AUDIENCE,
  DEV_GOOGLE_ISSUER,
  DevHmacIdTokenVerifier,
  signDevIdToken,
} from './google-id-token.js';

const verifier = new DevHmacIdTokenVerifier(DEV_ID_TOKEN_SECRET);

describe('DevHmacIdTokenVerifier', () => {
  it('accepts a local token without calling Google', async () => {
    const token = await signDevIdToken(
      { sub: 'athlete-sub', email: 'Athlete@Example.org' },
      DEV_ID_TOKEN_SECRET,
    );
    await expect(verifier.verify(token)).resolves.toEqual({
      issuer: DEV_GOOGLE_ISSUER,
      subject: 'athlete-sub',
      email: 'athlete@example.org',
    });
  });

  it('rejects an unverified email, a bad signature, and an expired token', async () => {
    const unverified = await signDevIdToken(
      { sub: 'athlete-sub', email: 'athlete@example.org', emailVerified: false },
      DEV_ID_TOKEN_SECRET,
    );
    const wrongKey = await signDevIdToken(
      { sub: 'athlete-sub', email: 'athlete@example.org' },
      'another-dev-secret-value',
    );
    const expired = await signDevIdToken(
      { sub: 'athlete-sub', email: 'athlete@example.org' },
      DEV_ID_TOKEN_SECRET,
      { expiresIn: Math.floor(Date.now() / 1000) - 180 },
    );
    const wrongAudience = await signDevIdToken(
      { sub: 'athlete-sub', email: 'athlete@example.org' },
      DEV_ID_TOKEN_SECRET,
      { audience: 'not-sangam' },
    );

    await expect(verifier.verify(unverified)).rejects.toThrow(/rejected/);
    await expect(verifier.verify(wrongKey)).rejects.toThrow(/rejected/);
    await expect(verifier.verify(expired)).rejects.toThrow(/rejected/);
    await expect(verifier.verify(wrongAudience)).rejects.toThrow(/rejected/);
    expect(DEV_GOOGLE_AUDIENCE).toBe('sangam-dev');
  });
});
