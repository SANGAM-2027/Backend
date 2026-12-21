import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrationsDirectory, MigrationChecksumError, runMigrations, type SqlClient } from './migration-runner.js';
import { splitSqlStatements } from './sql-script.js';

interface Call {
  text: string;
  params: readonly unknown[];
}

class FakeClient implements SqlClient {
  readonly calls: Call[] = [];
  private committed: { filename: string; checksum: string }[] = [];
  private pending: { filename: string; checksum: string }[] | null = null;
  failOn: string | null = null;

  async query<R extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[],
  ): Promise<{ rows: R[] }> {
    if (!Array.isArray(params)) {
      throw new Error('params array is required');
    }
    this.calls.push({ text, params: [...params] });
    const sql = text.trim();
    if (this.failOn && sql.includes(this.failOn)) {
      throw new Error('statement failed');
    }
    if (sql === 'BEGIN') {
      this.pending = [];
      return { rows: [] };
    }
    if (sql === 'COMMIT') {
      this.committed.push(...(this.pending ?? []));
      this.pending = null;
      return { rows: [] };
    }
    if (sql === 'ROLLBACK') {
      this.pending = null;
      return { rows: [] };
    }
    if (sql.startsWith('INSERT INTO schema_migrations')) {
      const filename = params[0];
      const checksum = params[1];
      if (typeof filename !== 'string' || typeof checksum !== 'string') {
        throw new Error('migration bookkeeping must be parameterized');
      }
      (this.pending ?? this.committed).push({ filename, checksum });
      return { rows: [] };
    }
    if (sql.startsWith('SELECT filename, checksum')) {
      const filename = params[0];
      const row = this.committed.find((applied) => applied.filename === filename);
      return { rows: row ? [row as unknown as R] : [] };
    }
    return { rows: [] };
  }
}

describe('runMigrations', () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'sangam-migrate-'));
    directories.push(directory);
    return directory;
  }

  it('applies files in order and skips an unchanged migration', async () => {
    const directory = await tempDir();
    await writeFile(join(directory, '0002_second.sql'), 'CREATE TABLE second (id int);\n');
    await writeFile(join(directory, '0001_first.sql'), 'CREATE TABLE first (id int);\n');
    const client = new FakeClient();

    const first = await runMigrations(client, directory);
    const second = await runMigrations(client, directory);

    expect(first).toEqual({ applied: ['0001_first.sql', '0002_second.sql'], skipped: [] });
    expect(second).toEqual({ applied: [], skipped: ['0001_first.sql', '0002_second.sql'] });

    const inserts = client.calls.filter((call) => call.text.startsWith('INSERT INTO schema_migrations'));
    expect(inserts.map((call) => call.params[0])).toEqual(['0001_first.sql', '0002_second.sql']);
    expect(inserts[0]?.params[1]).toBe(createHash('sha256').update('CREATE TABLE first (id int);\n').digest('hex'));
    expect(client.calls.every((call) => Array.isArray(call.params))).toBe(true);
    expect(client.calls.filter((call) => call.text === 'BEGIN')).toHaveLength(2);
  });

  it('rolls back a failed file and does not record it', async () => {
    const directory = await tempDir();
    await writeFile(join(directory, '0001_broken.sql'), 'CREATE TABLE ok (id int);\nSELECT broken;\n');
    const client = new FakeClient();
    client.failOn = 'SELECT broken';

    await expect(runMigrations(client, directory)).rejects.toThrow('statement failed');
    expect(client.calls.some((call) => call.text === 'ROLLBACK')).toBe(true);
    expect(client.calls.some((call) => call.text.startsWith('INSERT INTO schema_migrations'))).toBe(false);

    client.failOn = null;
    const retry = await runMigrations(client, directory);
    expect(retry.applied).toEqual(['0001_broken.sql']);
  });

  it('refuses an edited migration that was already applied', async () => {
    const directory = await tempDir();
    const filename = join(directory, '0001_init.sql');
    await writeFile(filename, 'CREATE TABLE widgets (id int);\n');
    const client = new FakeClient();
    await runMigrations(client, directory);
    await writeFile(filename, 'CREATE TABLE widgets (id int, name text);\n');

    await expect(runMigrations(client, directory)).rejects.toBeInstanceOf(MigrationChecksumError);
  });

  it('rejects a SQL filename that is not ordered', async () => {
    const directory = await tempDir();
    await writeFile(join(directory, 'notes.sql'), 'SELECT 1;\n');
    await expect(runMigrations(new FakeClient(), directory)).rejects.toThrow(/0001_name\.sql/);
  });
});

const MVP_TABLES = [
  'accessibility_need_selections',
  'accessibility_need_types',
  'accessibility_records',
  'audit_logs',
  'consent_records',
  'consent_types',
  'contact_messages',
  'duplicate_reviews',
  'editions',
  'event_registrations',
  'events',
  'food_entitlements',
  'food_preference_types',
  'food_redemptions',
  'idempotency_records',
  'meal_services',
  'paper_redemption_reconciliations',
  'participant_account_links',
  'participant_qr_credentials',
  'participant_registrations',
  'participants',
  'permissions',
  'registration_approval_history',
  'registration_emergency_contacts',
  'registration_food_preferences',
  'registration_participant_eligibility',
  'role_permissions',
  'roles',
  'scan_attempts',
  'service_stations',
  'sports',
  'staff_invitations',
  'system_bootstrap_state',
  'team_members',
  'teams',
  'user_authenticators',
  'user_role_assignments',
  'user_sessions',
  'users',
  'volunteer_assignments',
  'volunteer_profiles',
] as const;

const DEFERRED_TABLES = [
  'institutions',
  'institution_aliases',
  'participant_institutions',
  'event_categories',
  'scanner_devices',
  'event_check_ins',
  'notifications',
  'notification_deliveries',
  'outbox',
  'verification_tokens',
  'recovery_tokens',
];

describe('MVP migration files', () => {
  it('creates only the MVP tables, with the confirmed constraints and indexes', async () => {
    const directory = migrationsDirectory();
    const schema = await readFile(join(directory, '0001_mvp_schema.sql'), 'utf8');
    const seed = await readFile(join(directory, '0002_mvp_seed.sql'), 'utf8');
    const statements = splitSqlStatements(schema);

    const tables = statements
      .map((statement) => /^CREATE TABLE\s+([a-z0-9_]+)/i.exec(statement.replace(/^\s*--[^\n]*\n/gm, '').trim()))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => match[1])
      .sort();

    expect(tables).toEqual([...MVP_TABLES].sort());
    for (const deferred of DEFERRED_TABLES) {
      expect(tables).not.toContain(deferred);
    }

    expect(schema).not.toMatch(/category_id/);
    expect(schema).not.toMatch(/scanner_device_id/);
    expect(schema).toMatch(/institution_id uuid/);
    expect(schema).toMatch(/sync_state varchar\(20\) NOT NULL DEFAULT 'online'/);
    expect(schema).toMatch(/client_signature bytea/);
    expect(schema).toMatch(/CHECK \(method = 'google_oauth'\)/);
    expect(schema).toMatch(/CHECK \(relationship_type = 'email_match'\)/);
    expect(schema).toMatch(/CHECK \(unit_number = 1\)/);
    expect(schema).toMatch(/UNIQUE \(issuer, provider_subject\)/);
    expect(schema).toMatch(/UNIQUE \(edition_id, service_date, meal_period\)/);
    expect(schema).toMatch(/WHERE revoked_at IS NULL/);
    expect(schema).toMatch(/WHERE status = 'active'/);
    expect(schema).toMatch(/WHERE actor_user_id IS NULL/);
    expect(schema).toMatch(/WHERE sangam_id IS NOT NULL/);
    expect(schema).not.toMatch(/UNIQUE\s*\(\s*primary_email\s*\)/i);
    expect(schema).not.toMatch(/\$\d/);

    for (const statement of statements) {
      const tags = statement.match(/\$fn\$/g)?.length ?? 0;
      expect(tags % 2).toBe(0);
    }

    const indexNames = [...schema.matchAll(/CREATE (?:UNIQUE )?INDEX\s+([a-z0-9_]+)/gi)].map((match) => match[1]);
    expect(new Set(indexNames).size).toBe(indexNames.length);
    for (const name of indexNames) {
      expect(name?.length).toBeLessThanOrEqual(63);
    }

    for (const key of [
      'athletics',
      'cricket',
      'blind-cricket',
      'badminton',
      'table-tennis',
      'chess',
      'blind-chess',
      'basketball',
    ]) {
      expect(seed).toContain(`'${key}'`);
    }
    expect(seed).not.toContain("'carrom'");
    expect(seed).toContain('pending-out-of-band-provisioning');

    const sangam27 = await readFile(join(directory, '0006_sangam27_events.sql'), 'utf8');
    for (const key of ['sprint', 'javelin-throw', 'long-jump', 'shotput']) {
      expect(sangam27).toContain(`'${key}'`);
    }
    expect(sangam27).toContain('ON CONFLICT (edition_id, event_key) DO NOTHING');
    expect(sangam27).toMatch(/event_key IN \('athletics', 'basketball'\)/);

    const announcements = await readFile(join(directory, '0007_announcements.sql'), 'utf8');
    expect(announcements).toContain('CREATE TABLE announcements');
    expect(announcements).toContain('message varchar(280) NOT NULL');
    expect(announcements).toContain('REFERENCES users (id) ON DELETE SET NULL');

    const access = await readFile(join(directory, '0008_registration_type_access.sql'), 'utf8');
    expect(access).toContain('CREATE TABLE registration_type_access');
    expect(access).toContain('PRIMARY KEY (edition_id, registration_type)');
    expect(access).toContain("registration_type IN ('individual', 'team', 'escort', 'official', 'volunteer')");
    expect(access).not.toMatch(/\bINSERT\b|\bUPDATE\b|\bDELETE FROM\b/);
  });
});
