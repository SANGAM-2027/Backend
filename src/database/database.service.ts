import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import pg from 'pg';
import type { QueryResult, QueryResultRow } from 'pg';
import type { Env } from '../config/env.js';

export type SqlQuery = <R extends QueryResultRow = QueryResultRow>(
  text: string,
  params: readonly unknown[],
) => Promise<QueryResult<R>>;

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super('DATABASE_URL is not configured.');
    this.name = 'DatabaseNotConfiguredError';
  }
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: pg.Pool | null;

  constructor(config: ConfigService<Env, true>) {
    const connectionString = config.get('DATABASE_URL', { infer: true });
    this.pool = connectionString
      ? new pg.Pool({
          connectionString,
          max: 10,
          connectionTimeoutMillis: 3_000,
          idleTimeoutMillis: 30_000,
          query_timeout: 5_000,
        })
      : null;
    this.pool?.on('error', (error) => {
      this.logger.error(`Idle database client error: ${error.message}`);
    });
  }

  get isConfigured(): boolean {
    return this.pool !== null;
  }

  /** Values go in `params` as $1, $2, ... placeholders; never interpolate them into `text`. */
  async query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    params: readonly unknown[],
  ): Promise<QueryResult<R>> {
    if (!this.pool) {
      throw new DatabaseNotConfiguredError();
    }
    return this.pool.query<R>(text, [...params]);
  }

  /**
   * Run `work` in one transaction. Keep the callback free of network calls so
   * row locks are not held while waiting on another service.
   */
  async transaction<T>(work: (query: SqlQuery) => Promise<T>): Promise<T> {
    if (!this.pool) {
      throw new DatabaseNotConfiguredError();
    }
    const client = await this.pool.connect();
    const query: SqlQuery = (text, params) => client.query(text, [...params]);
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '5s'");
      try {
        const result = await work(query);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          this.logger.error(`Transaction rollback failed: ${(rollbackError as Error).name}`);
        }
        throw error;
      }
    } finally {
      client.release();
    }
  }

  async checkConnection(): Promise<boolean> {
    try {
      await this.query('SELECT 1', []);
      return true;
    } catch (error) {
      this.logger.warn(`Database connectivity check failed: ${(error as Error).message}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
