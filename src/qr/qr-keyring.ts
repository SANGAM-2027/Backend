import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  deriveWrappingKey,
  hasValidSignature,
  newWrappedSigningKey,
  parseCredentialToken,
  signCredentialToken,
  unwrapSigningKey,
  type ParsedCredentialToken,
} from './qr-codes.js';

export type CredentialTokenCheck = 'valid' | 'invalid';

/** Holds the key-wrapping key derived from QR_SIGNING_SECRET. Signing keys never leave this class unwrapped. */
@Injectable()
export class QrKeyring {
  private readonly wrappingKey: Buffer;

  constructor(config: ConfigService<Env, true>) {
    this.wrappingKey = deriveWrappingKey(config.get('QR_SIGNING_SECRET', { infer: true }));
  }

  static forSecret(secret: string): QrKeyring {
    const values: Record<string, unknown> = { QR_SIGNING_SECRET: secret };
    return new QrKeyring({ get: (key: string) => values[key] } as unknown as ConfigService<Env, true>);
  }

  newWrappedKey(): Buffer {
    return newWrappedSigningKey(this.wrappingKey);
  }

  /** The credential's static signed token. Deterministic, so it is recomputed rather than stored. */
  token(credentialId: string, wrappedKey: Buffer): string {
    const signingKey = unwrapSigningKey(this.wrappingKey, wrappedKey);
    if (!signingKey) throw new Error('QR signing key could not be unwrapped.');
    return signCredentialToken(credentialId, signingKey);
  }

  parse(token: string): ParsedCredentialToken | null {
    return parseCredentialToken(token);
  }

  check(parsed: ParsedCredentialToken, wrappedKey: Buffer): CredentialTokenCheck {
    const signingKey = unwrapSigningKey(this.wrappingKey, wrappedKey);
    return signingKey && hasValidSignature(parsed, signingKey) ? 'valid' : 'invalid';
  }
}
