import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from 'jose';

export const DEV_GOOGLE_ISSUER = 'https://sangam.local/dev-google';
export const DEV_GOOGLE_AUDIENCE = 'sangam-dev';

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const;
const GOOGLE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

export interface GoogleIdentity {
  issuer: string;
  subject: string;
  email: string;
}

export class GoogleTokenError extends Error {
  constructor() {
    super('Google ID token was rejected.');
    this.name = 'GoogleTokenError';
  }
}

export abstract class GoogleIdTokenVerifier {
  abstract verify(idToken: string): Promise<GoogleIdentity>;
}

export class DevHmacIdTokenVerifier extends GoogleIdTokenVerifier {
  constructor(private readonly secret: string) {
    super();
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    try {
      const { payload } = await jwtVerify(idToken, new TextEncoder().encode(this.secret), {
        issuer: DEV_GOOGLE_ISSUER,
        audience: DEV_GOOGLE_AUDIENCE,
        algorithms: ['HS256'],
        clockTolerance: 60,
      });
      return identityFromPayload(payload);
    } catch (error) {
      if (error instanceof GoogleTokenError) throw error;
      throw new GoogleTokenError();
    }
  }
}

export class GoogleJwksIdTokenVerifier extends GoogleIdTokenVerifier {
  constructor(private readonly clientId: string) {
    super();
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    try {
      const { payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
        issuer: [...GOOGLE_ISSUERS],
        audience: this.clientId,
        algorithms: ['RS256'],
        clockTolerance: 60,
      });
      return identityFromPayload(payload);
    } catch (error) {
      if (error instanceof GoogleTokenError) throw error;
      throw new GoogleTokenError();
    }
  }
}

export function identityFromPayload(payload: JWTPayload): GoogleIdentity {
  if (typeof payload.exp !== 'number') throw new GoogleTokenError();
  const subject = payload.sub;
  const email = payload.email;
  const verified = payload.email_verified;
  const issuer = payload.iss;
  if (typeof subject !== 'string' || subject.trim() === '' || subject.length > 255) throw new GoogleTokenError();
  if (typeof issuer !== 'string' || issuer.trim() === '' || issuer.length > 255) throw new GoogleTokenError();
  if (typeof email !== 'string' || !isEmail(email)) throw new GoogleTokenError();
  if (verified !== true && verified !== 'true') throw new GoogleTokenError();
  return { issuer, subject, email: email.trim().toLowerCase() };
}

function isEmail(value: string): boolean {
  return value.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(value);
}

/** Signs a local ID token. Used by tests and local development when Google credentials are unset. */
export async function signDevIdToken(
  claims: { sub: string; email: string; emailVerified?: boolean },
  secret: string,
  options?: { expiresIn?: string | number; issuer?: string; audience?: string },
): Promise<string> {
  return new SignJWT({
    email: claims.email,
    email_verified: claims.emailVerified ?? true,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuer(options?.issuer ?? DEV_GOOGLE_ISSUER)
    .setAudience(options?.audience ?? DEV_GOOGLE_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options?.expiresIn ?? '10m')
    .sign(new TextEncoder().encode(secret));
}
