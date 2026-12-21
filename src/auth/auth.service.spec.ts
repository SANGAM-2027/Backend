import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { DEV_ID_TOKEN_SECRET, DEV_QR_SIGNING_SECRET, type Env } from '../config/env.js';
import { DatabaseNotConfiguredError } from '../database/database.service.js';
import { ApiProblem } from '../http/api-problem.js';
import { AuthRepository } from './auth.repository.js';
import { AuthService } from './auth.service.js';
import { DevHmacIdTokenVerifier, signDevIdToken } from './google-id-token.js';
import { MemoryAuthRepository } from './memory-auth.repository.js';

function testConfig(overrides: Partial<Env> = {}): ConfigService<Env, true> {
  const values: Env = {
    NODE_ENV: 'test',
    PORT: 3001,
    DATABASE_URL: undefined,
    GOOGLE_CLIENT_ID: undefined,
    AUTH_DEV_ID_TOKEN_SECRET: DEV_ID_TOKEN_SECRET,
    BOOTSTRAP_TOKEN: 'test-bootstrap-token-value',
    BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: 'admin-google-subject',
    BOOTSTRAP_KEY: 'sangam-initial',
    SESSION_TTL_SECONDS: 3600,
    SESSION_COOKIE_SECURE: false,
    INVITATION_TTL_SECONDS: 604_800,
    PUBLIC_REGISTRATION_ENABLED: true,
    QR_SIGNING_SECRET: DEV_QR_SIGNING_SECRET,
    CORS_ORIGINS: [],
    TRUST_PROXY_HOPS: 0,
    RATE_LIMIT_REGISTRATION_IP_MAX: 30,
    RATE_LIMIT_REGISTRATION_EMAIL_MAX: 10,
    RATE_LIMIT_REGISTRATION_WINDOW_SECONDS: 600,
    RATE_LIMIT_SCANNER_MAX: 120,
    RATE_LIMIT_SCANNER_WINDOW_SECONDS: 60,
    ...overrides,
  };
  return { get: (key: keyof Env) => values[key] } as unknown as ConfigService<Env, true>;
}

function build(overrides?: Partial<Env>) {
  const memory = new MemoryAuthRepository();
  const service = new AuthService(
    memory,
    new DevHmacIdTokenVerifier(DEV_ID_TOKEN_SECRET),
    testConfig(overrides),
  );
  return { memory, service };
}

async function token(sub: string, email: string): Promise<string> {
  return signDevIdToken({ sub, email }, DEV_ID_TOKEN_SECRET);
}

async function expectProblem(work: Promise<unknown>, code: string): Promise<void> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiProblem);
    if (error instanceof ApiProblem) expect(error.problem.code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe('AuthService', () => {
  it('claims the initial administrator once for the allowlisted subject', async () => {
    const { memory, service } = build();
    const idToken = await token('admin-google-subject', 'admin@example.org');
    const claimed = await service.claimBootstrap({
      bootstrapToken: 'test-bootstrap-token-value',
      idToken,
      requestId: 'req_bootstrap1',
    });

    expect(claimed.account.roles).toEqual([{ key: 'system_administrator', editionId: null }]);
    expect(claimed.account.verifiedIdentifiers).toEqual({ email: true });
    expect(claimed.session.sessionToken).not.toBe(idToken);
    expect(memory.bootstrapConsumed()).toBe(true);
    expect(memory.bootstrapSubject()).toBe('admin-google-subject');
    expect(memory.auditActions()).toEqual(['bootstrap.admin_claimed']);
    expect(memory.userCount()).toBe(1);

    await expectProblem(
      service.claimBootstrap({
        bootstrapToken: 'test-bootstrap-token-value',
        idToken,
        requestId: 'req_bootstrap2',
      }),
      'BOOTSTRAP_CONSUMED',
    );
    expect(memory.userCount()).toBe(1);
  });

  it('rejects a bad bootstrap token, the wrong subject, and an unconfigured allowlist', async () => {
    const wrongToken = build();
    const idToken = await token('admin-google-subject', 'admin@example.org');
    await expectProblem(
      wrongToken.service.claimBootstrap({
        bootstrapToken: 'not-the-bootstrap-token',
        idToken,
        requestId: 'req_bootstrap3',
      }),
      'FORBIDDEN',
    );
    expect(wrongToken.memory.userCount()).toBe(0);

    const wrongSubject = build();
    await expectProblem(
      wrongSubject.service.claimBootstrap({
        bootstrapToken: 'test-bootstrap-token-value',
        idToken: await token('other-subject', 'other@example.org'),
        requestId: 'req_bootstrap4',
      }),
      'FORBIDDEN',
    );
    expect(wrongSubject.memory.userCount()).toBe(0);
    expect(wrongSubject.memory.bootstrapConsumed()).toBe(false);

    const placeholder = build({ BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT: undefined });
    await expectProblem(
      placeholder.service.claimBootstrap({
        bootstrapToken: 'test-bootstrap-token-value',
        idToken,
        requestId: 'req_bootstrap5',
      }),
      'SERVICE_UNAVAILABLE',
    );
    expect(placeholder.memory.bootstrapConsumed()).toBe(false);

    const conflict = build();
    conflict.memory.setAllowlistedSubject('already-provisioned-subject');
    await expectProblem(
      conflict.service.claimBootstrap({
        bootstrapToken: 'test-bootstrap-token-value',
        idToken,
        requestId: 'req_bootstrap6',
      }),
      'SERVICE_UNAVAILABLE',
    );
    expect(conflict.memory.bootstrapConsumed()).toBe(false);
  });

  it('signs an athlete in, links a matching registration, and refuses a disabled account', async () => {
    const { memory, service } = build();
    const participantId = memory.seedParticipant({
      displayName: 'Asha',
      registrationEmail: 'asha@example.org',
      registrationReference: 'REG-1',
    });
    const idToken = await token('asha-sub', 'Asha@Example.org');
    const signedIn = await service.signInWithGoogle({ idToken, requestId: 'req_login0001' });

    expect(signedIn.account.roles).toEqual([{ key: 'participant', editionId: null }]);
    expect(signedIn.account.participantLinks).toEqual([
      {
        participantId,
        displayName: 'Asha',
        registrationReference: 'REG-1',
        registrationType: 'individual',
        teamName: null,
        relationship: 'email_match',
      },
    ]);

    memory.setUserStatus(signedIn.account.userId, 'disabled');
    await expectProblem(
      service.signInWithGoogle({ idToken, requestId: 'req_login0002' }),
      'ACCOUNT_DISABLED',
    );
  });

  it('reports the registration type and team name on a linked team registration', async () => {
    const { memory, service } = build();
    memory.seedParticipant({
      displayName: 'Ravi',
      registrationEmail: 'ravi@example.org',
      registrationReference: 'REG-T1',
      registrationType: 'team',
      teamName: 'Thunder Wheels',
    });
    const signedIn = await service.signInWithGoogle({
      idToken: await token('ravi-sub', 'ravi@example.org'),
      requestId: 'req_login0003',
    });

    expect(signedIn.account.participantLinks).toEqual([
      expect.objectContaining({ registrationType: 'team', teamName: 'Thunder Wheels' }),
    ]);
  });

  it('grants a scanner invitation and refuses a mismatched or privileged invite', async () => {
    const { memory, service } = build();
    memory.seedInvitation({
      email: 'scan@example.org',
      roleKey: 'volunteer',
      token: 'scanner-invitation-token-0001',
      editionId: '00000000-0000-4000-8000-0000000000bb',
    });
    const signedIn = await service.signInWithGoogle({
      idToken: await token('scanner-sub', 'scan@example.org'),
      invitationToken: 'scanner-invitation-token-0001',
      requestId: 'req_scanner01',
    });
    expect(signedIn.account.roles).toEqual([
      { key: 'volunteer', editionId: '00000000-0000-4000-8000-0000000000bb' },
    ]);
    expect(memory.auditActions()).toEqual(['invitation.accepted']);
    expect(memory.volunteerProfileCount()).toBe(1);

    const mismatch = build();
    mismatch.memory.seedInvitation({
      email: 'scan@example.org',
      roleKey: 'volunteer',
      token: 'scanner-invitation-token-0002',
    });
    await expectProblem(
      mismatch.service.signInWithGoogle({
        idToken: await token('other-sub', 'other@example.org'),
        invitationToken: 'scanner-invitation-token-0002',
        requestId: 'req_scanner02',
      }),
      'INVITATION_EMAIL_MISMATCH',
    );
    expect(mismatch.memory.userCount()).toBe(0);
    expect(mismatch.memory.volunteerProfileCount()).toBe(0);

    const privileged = build();
    privileged.memory.seedInvitation({
      email: 'root@example.org',
      roleKey: 'system_administrator',
      token: 'admin-invitation-token-00001',
    });
    await expectProblem(
      privileged.service.signInWithGoogle({
        idToken: await token('root-sub', 'root@example.org'),
        invitationToken: 'admin-invitation-token-00001',
        requestId: 'req_scanner03',
      }),
      'DOMAIN_RULE_VIOLATION',
    );
    expect(privileged.memory.userCount()).toBe(0);
  });

  it('rotates a session and treats a second logout as safe', async () => {
    const { service } = build();
    const signedIn = await service.signInWithGoogle({
      idToken: await token('asha-sub', 'asha@example.org'),
      requestId: 'req_session01',
    });
    const refreshed = await service.refreshSession(signedIn.session.sessionToken);
    await expectProblem(
      service.authenticate(signedIn.session.sessionToken, 'SESSION_INVALID'),
      'SESSION_INVALID',
    );
    const current = await service.authenticate(refreshed.sessionToken, 'UNAUTHENTICATED');
    expect(current.permissions.has('account.self.read')).toBe(true);

    await service.revokeSession(refreshed.sessionToken);
    await service.revokeSession(refreshed.sessionToken);
    await expectProblem(service.authenticate(refreshed.sessionToken, 'UNAUTHENTICATED'), 'UNAUTHENTICATED');
  });

  it('reports the database as unavailable without querying Google again', async () => {
    const service = new AuthService(
      new (class extends AuthRepository {
        transaction<T>(): Promise<T> {
          return Promise.reject(new DatabaseNotConfiguredError());
        }
      })(),
      new DevHmacIdTokenVerifier(DEV_ID_TOKEN_SECRET),
      testConfig(),
    );
    await expectProblem(
      service.signInWithGoogle({
        idToken: await token('asha-sub', 'asha@example.org'),
        requestId: 'req_down0001',
      }),
      'SERVICE_UNAVAILABLE',
    );
  });
});
