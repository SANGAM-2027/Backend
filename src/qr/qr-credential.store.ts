import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import type { SqlQuery } from '../database/database.service.js';
import type { MemoryState } from '../database/memory-database.js';

export interface QrCredentialRow {
  id: string;
  issuedAt: Date;
}

/** Writes participant_qr_credentials. One active row per participant and edition. */
export interface QrCredentialStore {
  findActive(participantId: string, editionId: string): Promise<QrCredentialRow | null>;
  /** Returns null when another transaction already holds the active credential. */
  insert(input: { participantId: string; editionId: string; wrappedKey: Buffer }): Promise<QrCredentialRow | null>;
}

export class PgQrCredentialStore implements QrCredentialStore {
  constructor(private readonly query: SqlQuery) {}

  async findActive(participantId: string, editionId: string): Promise<QrCredentialRow | null> {
    const result = await this.query<CredentialSql>(
      `SELECT id, issued_at
       FROM participant_qr_credentials
       WHERE participant_id = $1 AND edition_id = $2 AND revoked_at IS NULL`,
      [participantId, editionId],
    );
    const row = result.rows[0];
    return row ? { id: row.id, issuedAt: row.issued_at } : null;
  }

  async insert(input: { participantId: string; editionId: string; wrappedKey: Buffer }): Promise<QrCredentialRow | null> {
    const result = await this.query<CredentialSql>(
      `INSERT INTO participant_qr_credentials (
         participant_id, edition_id, signing_key_wrapped, signing_key_version, credential_version, issued_at, valid_from
       ) VALUES ($1, $2, $3, 1, 1, now(), now())
       ON CONFLICT (participant_id, edition_id) WHERE revoked_at IS NULL DO NOTHING
       RETURNING id, issued_at`,
      [input.participantId, input.editionId, input.wrappedKey],
    );
    const row = result.rows[0];
    return row ? { id: row.id, issuedAt: row.issued_at } : null;
  }
}

export class MemoryQrCredentialStore implements QrCredentialStore {
  constructor(private readonly state: MemoryState) {}

  async findActive(participantId: string, editionId: string): Promise<QrCredentialRow | null> {
    const row = this.state.qrCredentials.find(
      (item) => item.participantId === participantId && item.editionId === editionId && item.revokedAt === null,
    );
    return row ? { id: row.id, issuedAt: row.issuedAt } : null;
  }

  async insert(input: { participantId: string; editionId: string; wrappedKey: Buffer }): Promise<QrCredentialRow | null> {
    if (await this.findActive(input.participantId, input.editionId)) return null;
    const row = {
      id: randomUUID(),
      participantId: input.participantId,
      editionId: input.editionId,
      wrappedKeyHex: input.wrappedKey.toString('hex'),
      issuedAt: new Date(),
      revokedAt: null,
    };
    this.state.qrCredentials.push(row);
    return { id: row.id, issuedAt: row.issuedAt };
  }
}

interface CredentialSql extends QueryResultRow {
  id: string;
  issued_at: Date;
}
