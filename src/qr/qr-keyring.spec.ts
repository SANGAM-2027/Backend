import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEV_QR_SIGNING_SECRET } from '../config/env.js';
import { deriveWrappingKey, parseCredentialToken, scanDigest, unwrapSigningKey, wrapSigningKey } from './qr-codes.js';
import { QrKeyring } from './qr-keyring.js';

const keyring = QrKeyring.forSecret(DEV_QR_SIGNING_SECRET);

describe('QR credential tokens', () => {
  it('signs a static token with no personal data or expiry that verifies against its own key only', () => {
    const credentialId = randomUUID();
    const wrapped = keyring.newWrappedKey();
    const token = keyring.token(credentialId, wrapped);

    expect(token).toMatch(/^v1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(token.split('.')).toHaveLength(3);
    expect(token).toContain(credentialId);

    const parsed = keyring.parse(token)!;
    expect(parsed.credentialId).toBe(credentialId);
    expect(keyring.check(parsed, wrapped)).toBe('valid');
    expect(keyring.check(parsed, keyring.newWrappedKey())).toBe('invalid');
  });

  it('returns the same token on every request and a different one for a replacement key', () => {
    const wrapped = keyring.newWrappedKey();
    const id = randomUUID();
    expect(keyring.token(id, wrapped)).toBe(keyring.token(id, wrapped));
    expect(keyring.token(id, keyring.newWrappedKey())).not.toBe(keyring.token(id, wrapped));
  });

  it('rejects forged, tampered, truncated, and malformed tokens', () => {
    const credentialId = randomUUID();
    const wrapped = keyring.newWrappedKey();
    const token = keyring.token(credentialId, wrapped);
    const [version, , mac] = token.split('.');

    const otherCredential = `${version}.${randomUUID()}.${mac}`;
    expect(keyring.check(parseCredentialToken(otherCredential)!, wrapped)).toBe('invalid');

    const flipped = Buffer.from(mac!, 'base64url');
    flipped[0]! ^= 1;
    const tamperedMac = `${version}.${credentialId}.${flipped.toString('base64url')}`;
    expect(keyring.check(parseCredentialToken(tamperedMac)!, wrapped)).toBe('invalid');

    const forged = `${version}.${credentialId}.${Buffer.alloc(32, 1).toString('base64url')}`;
    expect(keyring.check(parseCredentialToken(forged)!, wrapped)).toBe('invalid');

    const legacyDisplayCode = `${version}.${credentialId}.1797760000.${'A'.repeat(22)}.${mac}`;
    for (const bad of ['', 'v1', token.slice(0, -1), `${token}A`, token.replace('v1.', 'v2.'), 'SGM-2026-0001', `${token} `, legacyDisplayCode]) {
      expect(parseCredentialToken(bad)).toBeNull();
    }
  });

  it('cannot use a key wrapped under a different secret', () => {
    const wrapped = keyring.newWrappedKey();
    const token = keyring.token(randomUUID(), wrapped);
    const other = QrKeyring.forSecret('another-secret-that-is-at-least-32-chars');
    expect(other.check(parseCredentialToken(token)!, wrapped)).toBe('invalid');
    expect(() => other.token(randomUUID(), wrapped)).toThrow('could not be unwrapped');
  });

  it('wraps keys with authenticated encryption', () => {
    const kek = deriveWrappingKey(DEV_QR_SIGNING_SECRET);
    const key = Buffer.alloc(32, 7);
    const wrapped = wrapSigningKey(kek, key);
    expect(wrapped.includes(key)).toBe(false);
    expect(unwrapSigningKey(kek, wrapped)).toEqual(key);
    const flipped = Buffer.from(wrapped);
    flipped[flipped.length - 1]! ^= 1;
    expect(unwrapSigningKey(kek, flipped)).toBeNull();
    expect(scanDigest('x')).toHaveLength(32);
  });
});
