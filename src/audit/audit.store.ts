import type { QueryResultRow } from 'pg';
import type { SqlQuery } from '../database/database.service.js';

/** Audit summaries hold field names, keys, and counts only; never contact or sensitive values. */
export type AuditSummary = Record<string, string | number | boolean | null | readonly string[]>;

export interface AuditEntry {
  actorUserId: string | null;
  actorRoleKey: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  editionId: string | null;
  requestId: string;
  changeSummary: AuditSummary;
}

export interface AuditStore {
  insert(entry: AuditEntry): Promise<string>;
}

export class PgAuditStore implements AuditStore {
  constructor(private readonly query: SqlQuery) {}

  async insert(entry: AuditEntry): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO audit_logs (
         occurred_at, actor_user_id, actor_role_key, action, resource_type, resource_id,
         edition_id, outcome, request_id, change_summary
       ) VALUES (now(), $1, $2, $3, $4, $5, $6, 'success', $7, $8::jsonb)
       RETURNING id`,
      [
        entry.actorUserId,
        entry.actorRoleKey,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.editionId,
        entry.requestId,
        JSON.stringify(entry.changeSummary),
      ],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Audit insert did not return an id.');
    return row.id;
  }
}

interface IdSql extends QueryResultRow {
  id: string;
}
