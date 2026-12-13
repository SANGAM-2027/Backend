import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import {
  MemoryAuditStore,
  MemoryDatabase,
  MemoryIdempotencyStore,
  type MemoryEvent,
  type MemoryState,
} from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import type { EventTemplate } from './event-catalog.js';
import {
  EditionsRepository,
  type EditionRow,
  type EditionsUnitOfWork,
  type EditionValues,
  type EventRow,
  type LockedEventRow,
  type NewEdition,
} from './editions.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgEditionsRepository. */
export class MemoryEditionsRepository extends EditionsRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: EditionsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryEditionsUnit(state)));
  }
}

class MemoryEditionsUnit implements EditionsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
    this.audit = new MemoryAuditStore(state);
  }

  async insertEdition(input: NewEdition): Promise<EditionRow | null> {
    if (this.state.editions.some((row) => row.editionKey === input.editionKey)) return null;
    const now = new Date();
    const row: EditionRow = {
      id: randomUUID(),
      editionKey: input.editionKey,
      displayName: input.displayName,
      status: 'draft',
      timeZone: input.timeZone,
      registrationOpensAt: null,
      registrationClosesAt: null,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.state.editions.push(row);
    return { ...row };
  }

  async attachEvents(editionId: string, templates: readonly EventTemplate[]): Promise<number> {
    let inserted = 0;
    for (const template of templates) {
      if (!this.state.sports.includes(template.sportKey)) continue;
      if (this.state.events.some((row) => row.editionId === editionId && row.key === template.key)) continue;
      this.state.events.push({
        id: randomUUID(),
        editionId,
        sportKey: template.sportKey,
        key: template.key,
        displayName: template.displayName,
        status: 'draft',
        registrationOpensAt: null,
        registrationClosesAt: null,
        updatedAt: new Date(),
      });
      inserted += 1;
    }
    return inserted;
  }

  async findEdition(editionId: string): Promise<EditionRow | null> {
    const row = this.state.editions.find((item) => item.id === editionId);
    return row ? { ...row } : null;
  }

  async lockEdition(editionId: string): Promise<EditionRow | null> {
    return this.findEdition(editionId);
  }

  async updateEdition(editionId: string, expectedVersion: number, values: EditionValues): Promise<EditionRow | null> {
    const row = this.state.editions.find((item) => item.id === editionId && item.version === expectedVersion);
    if (!row) return null;
    Object.assign(row, values, { version: row.version + 1, updatedAt: new Date() });
    return { ...row };
  }

  async listEvents(editionId: string): Promise<EventRow[]> {
    return this.state.events
      .filter((row) => row.editionId === editionId)
      .sort((left, right) => left.key.localeCompare(right.key))
      .map(toEventRow);
  }

  async listPublishedEvents(editionId: string, afterId: string | null, limit: number): Promise<EventRow[]> {
    return this.state.events
      .filter((row) => row.editionId === editionId && row.status === 'published' && (afterId === null || row.id > afterId))
      .sort((left, right) => (left.id < right.id ? -1 : 1))
      .slice(0, limit)
      .map(toEventRow);
  }

  async lockEvent(eventId: string): Promise<LockedEventRow | null> {
    const row = this.state.events.find((item) => item.id === eventId);
    if (!row) return null;
    const edition = this.state.editions.find((item) => item.id === row.editionId);
    return { ...toEventRow(row), editionStatus: edition?.status ?? 'closed' };
  }

  async updateEventStatus(eventId: string, status: string): Promise<EventRow> {
    const row = this.state.events.find((item) => item.id === eventId);
    if (!row) throw new Error('Event update did not return a row.');
    row.status = status;
    row.updatedAt = new Date();
    return toEventRow(row);
  }
}

function toEventRow(row: MemoryEvent): EventRow {
  return {
    id: row.id,
    editionId: row.editionId,
    key: row.key,
    sportKey: row.sportKey,
    displayName: row.displayName,
    status: row.status,
    registrationOpensAt: row.registrationOpensAt,
    registrationClosesAt: row.registrationClosesAt,
    updatedAt: row.updatedAt,
  };
}
