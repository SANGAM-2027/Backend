import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { validateEnv } from '../config/env.js';
import { migrationsDirectory, runMigrations, type SqlClient } from './migration-runner.js';

/** Apply KEY=value lines. Existing variables win. Values are never logged. */
export function applyEnvLines(contents: string, env: NodeJS.ProcessEnv): void {
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const separator = stripped.indexOf('=');
    if (separator <= 0) continue;
    const key = stripped.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = stripped.slice(separator + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
    if (quoted) value = value.slice(1, -1);
    if (env[key] === undefined) env[key] = value;
  }
}

export async function main(): Promise<void> {
  const backendRoot = fileURLToPath(new URL('../..', import.meta.url));
  const envPath = resolve(backendRoot, '.env');
  if (existsSync(envPath)) {
    applyEnvLines(readFileSync(envPath, 'utf8'), process.env);
  }

  const env = validateEnv({ ...process.env });
  if (!env.DATABASE_URL) {
    console.error('DATABASE_URL is not configured. Set it in Backend/.env before migrating.');
    process.exitCode = 1;
    return;
  }

  const pool = new pg.Pool({
    connectionString: env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    query_timeout: 120_000,
    application_name: 'sangam-migrate',
  });
  const pgClient = await pool.connect();
  const client: SqlClient = {
    query: (text, params) => pgClient.query(text, [...params]),
  };

  try {
    const report = await runMigrations(client, migrationsDirectory());
    const applied = report.applied.length > 0 ? report.applied.join(', ') : '(none)';
    const skipped = report.skipped.length > 0 ? report.skipped.join(', ') : '(none)';
    console.log(`Applied ${report.applied.length} migration(s): ${applied}`);
    console.log(`Skipped ${report.skipped.length} already applied: ${skipped}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Migration failed';
    console.error(message.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]'));
    process.exitCode = 1;
  } finally {
    pgClient.release();
    await pool.end();
  }
}

const entry = process.argv[1]?.replaceAll('\\', '/');
if (entry?.endsWith('/migrate.ts') || entry?.endsWith('/migrate.js')) {
  await main();
}
