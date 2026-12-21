import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, type MemoryState } from '../database/memory-database.js';
import {
  AnnouncementsRepository,
  type AnnouncementChanges,
  type AnnouncementRow,
  type AnnouncementsUnitOfWork,
  type NewAnnouncement,
} from './announcements.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgAnnouncementsRepository. */
export class MemoryAnnouncementsRepository extends AnnouncementsRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  async listActive(limit: number): Promise<AnnouncementRow[]> {
    const now = new Date();
    return newestFirst(this.database.state.announcements)
      .filter((row) => row.isActive && (row.expiresAt === null || row.expiresAt > now))
      .slice(0, limit)
      .map((row) => structuredClone(row));
  }

  transaction<T>(work: (unit: AnnouncementsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryAnnouncementsUnit(state)));
  }
}

class MemoryAnnouncementsUnit implements AnnouncementsUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.audit = new MemoryAuditStore(state);
  }

  async listAll(limit: number): Promise<AnnouncementRow[]> {
    return newestFirst(this.state.announcements)
      .slice(0, limit)
      .map((row) => structuredClone(row));
  }

  async insert(input: NewAnnouncement): Promise<AnnouncementRow> {
    const now = new Date();
    const row: AnnouncementRow = { id: randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.state.announcements.push(row);
    return structuredClone(row);
  }

  async update(id: string, changes: AnnouncementChanges): Promise<AnnouncementRow | null> {
    const row = this.state.announcements.find((item) => item.id === id);
    if (!row) return null;
    if (changes.message !== undefined) row.message = changes.message;
    if (changes.isActive !== undefined) row.isActive = changes.isActive;
    if (changes.expiresAt !== undefined) row.expiresAt = changes.expiresAt;
    row.updatedAt = new Date();
    return structuredClone(row);
  }

  async delete(id: string): Promise<boolean> {
    const index = this.state.announcements.findIndex((item) => item.id === id);
    if (index === -1) return false;
    this.state.announcements.splice(index, 1);
    return true;
  }
}

function newestFirst(rows: readonly AnnouncementRow[]): AnnouncementRow[] {
  return [...rows].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}
