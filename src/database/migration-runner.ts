import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSqlStatements } from './sql-script.js';

const MIGRATION_FILENAME = /^[0-9]{4}_[a-z0-9_]+\.sql$/;
const MIGRATION_LOCK_KEY = 8142026;

export interface SqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params: readonly unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface MigrationReport {
  applied: string[];
  skipped: string[];
}

export class MigrationChecksumError extends Error {
  readonly filename: string;

  constructor(filename: string) {
    super(
      `Migration ${filename} was already applied with a different checksum. Add a new migration file instead of editing it.`,
    );
    this.name = 'MigrationChecksumError';
    this.filename = filename;
  }
}

interface AppliedMigration extends Record<string, unknown> {
  filename: string;
  checksum: string;
}

/** Directory of SQL migrations, stable from both src/ and dist/. */
export function migrationsDirectory(): string {
  return fileURLToPath(new URL('../../migrations', import.meta.url));
}

export async function listMigrationFiles(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isErrno(error) && error.code === 'ENOENT') {
      throw new Error(`Migrations directory not found: ${directory}`);
    }
    throw error;
  }

  const sqlFiles = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.sql')).map((entry) => entry.name);
  const invalid = sqlFiles.filter((name) => !MIGRATION_FILENAME.test(name));
  if (invalid.length > 0) {
    throw new Error(`Migration filenames must look like 0001_name.sql: ${invalid.join(', ')}`);
  }
  return sqlFiles.sort();
}

/**
 * Apply pending SQL migrations on one connection.
 * Bookkeeping values are bound as parameters. Migration files are constant SQL
 * and each statement is executed with an empty parameter list.
 */
export async function runMigrations(client: SqlClient, directory: string): Promise<MigrationReport> {
  const applied: string[] = [];
  const skipped: string[] = [];

  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         filename text PRIMARY KEY,
         checksum text NOT NULL,
         applied_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT schema_migrations_filename_chk CHECK (filename ~ '^[0-9]{4}_[a-z0-9_]+\\.sql$'),
         CONSTRAINT schema_migrations_checksum_chk CHECK (checksum ~ '^[0-9a-f]{64}$')
       )`,
      [],
    );

    for (const filename of await listMigrationFiles(directory)) {
      const sql = await readFile(join(directory, filename), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query<AppliedMigration>(
        'SELECT filename, checksum FROM schema_migrations WHERE filename = $1',
        [filename],
      );
      const row = existing.rows[0];
      if (row) {
        if (row.checksum !== checksum) throw new MigrationChecksumError(filename);
        skipped.push(filename);
        continue;
      }

      await applyFile(client, filename, sql, checksum);
      applied.push(filename);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
  }

  return { applied, skipped };
}

async function applyFile(client: SqlClient, filename: string, sql: string, checksum: string): Promise<void> {
  await client.query('BEGIN', []);
  try {
    await client.query("SET LOCAL lock_timeout = '10s'", []);
    await client.query("SET LOCAL statement_timeout = '120s'", []);
    await client.query('SET LOCAL search_path = public', []);
    for (const statement of splitSqlStatements(sql)) {
      await client.query(statement, []);
    }
    await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [filename, checksum]);
    await client.query('COMMIT', []);
  } catch (error) {
    try {
      await client.query('ROLLBACK', []);
    } catch {
      // Report the statement that failed, not a secondary rollback error.
    }
    throw error;
  }
}

function isErrno(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
