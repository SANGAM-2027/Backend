import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

const WRAP_FORMAT = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SIGNING_KEY_BYTES = 32;

const CREDENTIAL_TOKEN_PATTERN =
  /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

export interface ParsedCredentialToken {
  credentialId: string;
  signedPart: string;
  mac: Buffer;
}

/** Derives the AES-256 key that wraps every QR signing key from QR_SIGNING_SECRET. */
export function deriveWrappingKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), 'sangam-qr', 'qr-signing-key-wrap-v1', 32));
}

/** A fresh random HMAC key for one credential, returned only in wrapped form. */
export function newWrappedSigningKey(wrappingKey: Buffer): Buffer {
  return wrapSigningKey(wrappingKey, randomBytes(SIGNING_KEY_BYTES));
}

export function wrapSigningKey(wrappingKey: Buffer, signingKey: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', wrappingKey, iv);
  const sealed = Buffer.concat([cipher.update(signingKey), cipher.final()]);
  return Buffer.concat([Buffer.from([WRAP_FORMAT]), iv, cipher.getAuthTag(), sealed]);
}

/** Returns null when the envelope is malformed or was wrapped under a different secret. */
export function unwrapSigningKey(wrappingKey: Buffer, wrapped: Buffer): Buffer | null {
  if (wrapped.length !== 1 + IV_BYTES + TAG_BYTES + SIGNING_KEY_BYTES || wrapped[0] !== WRAP_FORMAT) return null;
  const iv = wrapped.subarray(1, 1 + IV_BYTES);
  const tag = wrapped.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const sealed = wrapped.subarray(1 + IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', wrappingKey, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(sealed), decipher.final()]);
  } catch {
    return null;
  }
}

/**
 * `v1.<credentialId>.<hmac>`; no personal data and no expiry. The same credential always yields the
 * same token, which stays valid until the credential row is revoked.
 */
export function signCredentialToken(credentialId: string, signingKey: Buffer): string {
  const signedPart = `v1.${credentialId.toLowerCase()}`;
  return `${signedPart}.${sign(signingKey, signedPart).toString('base64url')}`;
}

export function parseCredentialToken(token: string): ParsedCredentialToken | null {
  const match = CREDENTIAL_TOKEN_PATTERN.exec(token);
  if (!match) return null;
  const [, credentialId, mac] = match;
  return {
    credentialId: credentialId!,
    signedPart: token.slice(0, token.lastIndexOf('.')),
    mac: Buffer.from(mac!, 'base64url'),
  };
}

export function hasValidSignature(parsed: ParsedCredentialToken, signingKey: Buffer): boolean {
  const expected = sign(signingKey, parsed.signedPart);
  return parsed.mac.length === expected.length && timingSafeEqual(parsed.mac, expected);
}

/** Stored on scan attempts instead of the presented token or typed reference. */
export function scanDigest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function sign(signingKey: Buffer, signedPart: string): Buffer {
  return createHmac('sha256', signingKey).update(signedPart, 'utf8').digest();
}
