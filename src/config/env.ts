import { z } from 'zod';

/** Local-only HMAC secret. Production rejects any use of the dev ID-token verifier. */
export const DEV_ID_TOKEN_SECRET = 'sangam-dev-id-token-secret';

/** Local and test key-wrapping secret for QR signing keys. Production must set its own. */
export const DEV_QR_SIGNING_SECRET = 'sangam-dev-qr-signing-secret-local-only';

/** Seed value in system_bootstrap_state. It is not a Google account. */
export const BOOTSTRAP_SUBJECT_PLACEHOLDER = 'pending-out-of-band-provisioning';

/** Next.js website and Vite scanner dev servers. Production has no default: browser traffic is same-origin. */
export const DEV_CORS_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'] as const;

const emptyToUndefined = (value: unknown) => (value === '' ? undefined : value);

const optionalText = (max: number, min = 1) =>
  z.preprocess(emptyToUndefined, z.string().min(min).max(max).optional());

function isExactOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

const originList = z.preprocess(
  (value) =>
    typeof value === 'string' && value.trim() !== ''
      ? value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item !== '')
      : undefined,
  z
    .array(
      z
        .string()
        .max(200)
        .refine(isExactOrigin, 'Each origin must be an exact scheme://host[:port] with no path or wildcard.'),
    )
    .max(20)
    .optional(),
);

const positiveInt = (max: number, fallback: number) => z.coerce.number().int().min(1).max(max).default(fallback);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    DATABASE_URL: z.preprocess(
      emptyToUndefined,
      z.url({ protocol: /^postgres(ql)?$/, error: 'Must be a postgres:// or postgresql:// URL.' }).optional(),
    ),
    GOOGLE_CLIENT_ID: optionalText(200),
    AUTH_DEV_ID_TOKEN_SECRET: optionalText(200, 16),
    BOOTSTRAP_TOKEN: optionalText(200, 16),
    BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: optionalText(255),
    BOOTSTRAP_KEY: z.string().regex(/^[a-z0-9-]{1,80}$/).default('sangam-initial'),
    SESSION_TTL_SECONDS: z.coerce.number().int().min(300).max(7_776_000).default(1_209_600),
    SESSION_COOKIE_SECURE: z.preprocess(
      emptyToUndefined,
      z.enum(['true', 'false']).optional(),
    ),
    INVITATION_TTL_SECONDS: z.coerce.number().int().min(3600).max(2_592_000).default(604_800),
    PUBLIC_REGISTRATION_ENABLED: z.preprocess(
      emptyToUndefined,
      z.enum(['true', 'false']).optional(),
    ),
    QR_SIGNING_SECRET: optionalText(200, 32),
    CORS_ORIGINS: originList,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    RATE_LIMIT_REGISTRATION_IP_MAX: positiveInt(10_000, 30),
    RATE_LIMIT_REGISTRATION_EMAIL_MAX: positiveInt(1_000, 10),
    RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: positiveInt(86_400, 600),
    RATE_LIMIT_SCANNER_MAX: positiveInt(100_000, 120),
    RATE_LIMIT_SCANNER_WINDOW_SECONDS: positiveInt(3_600, 60),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DATABASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required when NODE_ENV=production.',
      });
    }
    if (env.NODE_ENV === 'production' && !env.GOOGLE_CLIENT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'GOOGLE_CLIENT_ID is required when NODE_ENV=production.',
      });
    }
    if (env.NODE_ENV === 'production' && env.AUTH_DEV_ID_TOKEN_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_DEV_ID_TOKEN_SECRET'],
        message: 'AUTH_DEV_ID_TOKEN_SECRET must not be set when NODE_ENV=production.',
      });
    }
    if (env.NODE_ENV === 'production' && env.SESSION_COOKIE_SECURE === 'false') {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_COOKIE_SECURE'],
        message: 'SESSION_COOKIE_SECURE must not be false when NODE_ENV=production.',
      });
    }
    if (env.NODE_ENV === 'production' && (!env.QR_SIGNING_SECRET || env.QR_SIGNING_SECRET === DEV_QR_SIGNING_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['QR_SIGNING_SECRET'],
        message: 'QR_SIGNING_SECRET must be set to a non-default value when NODE_ENV=production.',
      });
    }
    if (env.NODE_ENV === 'production' && env.CORS_ORIGINS?.some((origin) => !origin.startsWith('https://'))) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must list https:// origins only when NODE_ENV=production.',
      });
    }
    if (env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT === BOOTSTRAP_SUBJECT_PLACEHOLDER) {
      ctx.addIssue({
        code: 'custom',
        path: ['BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT'],
        message: 'Use the real Google subject, not the seed placeholder.',
      });
    }
  })
  .transform((env) => ({
    NODE_ENV: env.NODE_ENV,
    PORT: env.PORT,
    DATABASE_URL: env.DATABASE_URL,
    GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID,
    AUTH_DEV_ID_TOKEN_SECRET:
      env.AUTH_DEV_ID_TOKEN_SECRET ??
      (env.NODE_ENV === 'production' || env.GOOGLE_CLIENT_ID ? undefined : DEV_ID_TOKEN_SECRET),
    BOOTSTRAP_TOKEN: env.BOOTSTRAP_TOKEN,
    BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: env.BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT,
    BOOTSTRAP_KEY: env.BOOTSTRAP_KEY,
    SESSION_TTL_SECONDS: env.SESSION_TTL_SECONDS,
    SESSION_COOKIE_SECURE: env.SESSION_COOKIE_SECURE
      ? env.SESSION_COOKIE_SECURE === 'true'
      : env.NODE_ENV === 'production',
    INVITATION_TTL_SECONDS: env.INVITATION_TTL_SECONDS,
    // Production keeps POST /registrations closed until the consent wording is approved.
    PUBLIC_REGISTRATION_ENABLED: env.PUBLIC_REGISTRATION_ENABLED
      ? env.PUBLIC_REGISTRATION_ENABLED === 'true'
      : env.NODE_ENV !== 'production',
    QR_SIGNING_SECRET: env.QR_SIGNING_SECRET ?? DEV_QR_SIGNING_SECRET,
    CORS_ORIGINS: env.CORS_ORIGINS ?? (env.NODE_ENV === 'production' ? [] : [...DEV_CORS_ORIGINS]),
    TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS,
    RATE_LIMIT_REGISTRATION_IP_MAX: env.RATE_LIMIT_REGISTRATION_IP_MAX,
    RATE_LIMIT_REGISTRATION_EMAIL_MAX: env.RATE_LIMIT_REGISTRATION_EMAIL_MAX,
    RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: env.RATE_LIMIT_REGISTRATION_WINDOW_SECONDS,
    RATE_LIMIT_SCANNER_MAX: env.RATE_LIMIT_SCANNER_MAX,
    RATE_LIMIT_SCANNER_WINDOW_SECONDS: env.RATE_LIMIT_SCANNER_WINDOW_SECONDS,
  }));

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    // Issue messages only; values are never echoed because they may be secrets.
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return result.data;
}
