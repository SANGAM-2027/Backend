import type { QueryResultRow } from 'pg';
import type { SqlQuery } from '../database/database.service.js';

export interface IdempotencyScope {
  scope: string;
  actorUserId: string | null;
  key: string;
}

export interface StoredResponse {
  fingerprint: Buffer;
  status: number;
  body: unknown;
}

export interface SaveResponseInput extends IdempotencyScope {
  fingerprint: Buffer;
  status: number;
  body: unknown;
  resourceType: string;
  resourceId: string | null;
  expiresAt: Date;
}

export interface IdempotencyStore {
  /** Serializes concurrent requests that share a key until the transaction ends. */
  lock(scope: IdempotencyScope): Promise<void>;
  find(scope: IdempotencyScope): Promise<StoredResponse | null>;
  save(input: SaveResponseInput): Promise<void>;
}

export class PgIdempotencyStore implements IdempotencyStore {
  constructor(private readonly query: SqlQuery) {}

  async lock(scope: IdempotencyScope): Promise<void> {
    await this.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey(scope)]);
  }

  async find(scope: IdempotencyScope): Promise<StoredResponse | null> {
    const result = await this.query<StoredSql>(
      `SELECT request_fingerprint, response_status, response_body_redacted
       FROM idempotency_records
       WHERE scope = $1
         AND actor_user_id IS NOT DISTINCT FROM $2
         AND idempotency_key = $3`,
      [scope.scope, scope.actorUserId, scope.key],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { fingerprint: row.request_fingerprint, status: row.response_status, body: row.response_body_redacted };
  }

  async save(input: SaveResponseInput): Promise<void> {
    await this.query(
      `INSERT INTO idempotency_records (
         scope, actor_user_id, idempotency_key, request_fingerprint, response_status,
         response_body_redacted, resource_type, resource_id, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
      [
        input.scope,
        input.actorUserId,
        input.key,
        input.fingerprint,
        input.status,
        JSON.stringify(input.body),
        input.resourceType,
        input.resourceId,
        input.expiresAt,
      ],
    );
  }
}

export function lockKey(scope: IdempotencyScope): string {
  return `${scope.scope}:${scope.actorUserId ?? 'guest'}:${scope.key}`;
}

interface StoredSql extends QueryResultRow {
  request_fingerprint: Buffer;
  response_status: number;
  response_body_redacted: unknown;
}
