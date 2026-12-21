import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';

export interface AccessEditionRow {
  id: string;
  displayName: string;
  status: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
}

export interface RegistrationTypeAccessRow {
  registrationType: string;
  isOpen: boolean;
  updatedByUserId: string | null;
  updatedAt: Date;
}

export interface RegistrationAccessUnitOfWork {
  readonly audit: AuditStore;
  findEdition(editionId: string): Promise<AccessEditionRow | null>;
  listAccess(editionId: string): Promise<RegistrationTypeAccessRow[]>;
  /** Inserts or overwrites the switch for each listed type. */
  saveAccess(editionId: string, settings: readonly { registrationType: string; isOpen: boolean }[], userId: string): Promise<void>;
}

@Injectable()
export abstract class RegistrationAccessRepository {
  /** Active editions with their stored switches, for the public status. Runs outside a transaction. */
  abstract listActiveEditions(): Promise<(AccessEditionRow & { access: RegistrationTypeAccessRow[] })[]>;
  abstract transaction<T>(work: (unit: RegistrationAccessUnitOfWork) => Promise<T>): Promise<T>;
}

const EDITION_COLUMNS = 'id, display_name, status, registration_opens_at, registration_closes_at';
const ACCESS_COLUMNS = 'registration_type, is_open, updated_by_user_id, updated_at';

@Injectable()
export class PgRegistrationAccessRepository extends RegistrationAccessRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async listActiveEditions(): Promise<(AccessEditionRow & { access: RegistrationTypeAccessRow[] })[]> {
    const editions = await this.database.query<EditionSql>(
      `SELECT ${EDITION_COLUMNS} FROM editions WHERE status = 'active' ORDER BY id`,
      [],
    );
    if (editions.rows.length === 0) return [];
    const access = await this.database.query<AccessSql & { edition_id: string }>(
      `SELECT edition_id, ${ACCESS_COLUMNS}
       FROM registration_type_access
       WHERE edition_id = ANY($1::uuid[])`,
      [editions.rows.map((row) => row.id)],
    );
    return editions.rows.map((row) => ({
      ...toEdition(row),
      access: access.rows.filter((item) => item.edition_id === row.id).map(toAccess),
    }));
  }

  transaction<T>(work: (unit: RegistrationAccessUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgRegistrationAccessUnitOfWork(query)));
  }
}

export class PgRegistrationAccessUnitOfWork implements RegistrationAccessUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.audit = new PgAuditStore(query);
  }

  async findEdition(editionId: string): Promise<AccessEditionRow | null> {
    const result = await this.query<EditionSql>(`SELECT ${EDITION_COLUMNS} FROM editions WHERE id = $1`, [editionId]);
    const row = result.rows[0];
    return row ? toEdition(row) : null;
  }

  async listAccess(editionId: string): Promise<RegistrationTypeAccessRow[]> {
    const result = await this.query<AccessSql>(
      `SELECT ${ACCESS_COLUMNS} FROM registration_type_access WHERE edition_id = $1`,
      [editionId],
    );
    return result.rows.map(toAccess);
  }

  async saveAccess(
    editionId: string,
    settings: readonly { registrationType: string; isOpen: boolean }[],
    userId: string,
  ): Promise<void> {
    if (settings.length === 0) return;
    await this.query(
      `INSERT INTO registration_type_access (edition_id, registration_type, is_open, updated_by_user_id, updated_at)
       SELECT $1, picked.registration_type, picked.is_open, $4, now()
       FROM unnest($2::varchar[], $3::boolean[]) AS picked(registration_type, is_open)
       ON CONFLICT (edition_id, registration_type) DO UPDATE
       SET is_open = EXCLUDED.is_open, updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = EXCLUDED.updated_at`,
      [editionId, settings.map((item) => item.registrationType), settings.map((item) => item.isOpen), userId],
    );
  }
}

function toEdition(row: EditionSql): AccessEditionRow {
  return {
    id: row.id,
    displayName: row.display_name,
    status: row.status,
    registrationOpensAt: row.registration_opens_at,
    registrationClosesAt: row.registration_closes_at,
  };
}

function toAccess(row: AccessSql): RegistrationTypeAccessRow {
  return {
    registrationType: row.registration_type,
    isOpen: row.is_open,
    updatedByUserId: row.updated_by_user_id,
    updatedAt: row.updated_at,
  };
}

interface EditionSql extends QueryResultRow {
  id: string;
  display_name: string;
  status: string;
  registration_opens_at: Date | null;
  registration_closes_at: Date | null;
}

interface AccessSql extends QueryResultRow {
  registration_type: string;
  is_open: boolean;
  updated_by_user_id: string | null;
  updated_at: Date;
}
