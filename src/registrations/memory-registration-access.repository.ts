import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, type MemoryEdition, type MemoryState } from '../database/memory-database.js';
import {
  RegistrationAccessRepository,
  type AccessEditionRow,
  type RegistrationAccessUnitOfWork,
  type RegistrationTypeAccessRow,
} from './registration-access.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgRegistrationAccessRepository. */
export class MemoryRegistrationAccessRepository extends RegistrationAccessRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  async listActiveEditions(): Promise<(AccessEditionRow & { access: RegistrationTypeAccessRow[] })[]> {
    const state = this.database.state;
    return state.editions
      .filter((row) => row.status === 'active')
      .map((row) => ({ ...toEdition(row), access: accessFor(state, row.id) }));
  }

  transaction<T>(work: (unit: RegistrationAccessUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryRegistrationAccessUnit(state)));
  }
}

class MemoryRegistrationAccessUnit implements RegistrationAccessUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.audit = new MemoryAuditStore(state);
  }

  async findEdition(editionId: string): Promise<AccessEditionRow | null> {
    const row = this.state.editions.find((item) => item.id === editionId);
    return row ? toEdition(row) : null;
  }

  async listAccess(editionId: string): Promise<RegistrationTypeAccessRow[]> {
    return accessFor(this.state, editionId);
  }

  async saveAccess(
    editionId: string,
    settings: readonly { registrationType: string; isOpen: boolean }[],
    userId: string,
  ): Promise<void> {
    const now = new Date();
    for (const setting of settings) {
      const row = this.state.registrationTypeAccess.find(
        (item) => item.editionId === editionId && item.registrationType === setting.registrationType,
      );
      if (row) {
        row.isOpen = setting.isOpen;
        row.updatedByUserId = userId;
        row.updatedAt = now;
      } else {
        this.state.registrationTypeAccess.push({ editionId, ...setting, updatedByUserId: userId, updatedAt: now });
      }
    }
  }
}

function toEdition(row: MemoryEdition): AccessEditionRow {
  return {
    id: row.id,
    displayName: row.displayName,
    status: row.status,
    registrationOpensAt: row.registrationOpensAt,
    registrationClosesAt: row.registrationClosesAt,
  };
}

function accessFor(state: MemoryState, editionId: string): RegistrationTypeAccessRow[] {
  return state.registrationTypeAccess
    .filter((row) => row.editionId === editionId)
    .map((row) => ({
      registrationType: row.registrationType,
      isOpen: row.isOpen,
      updatedByUserId: row.updatedByUserId,
      updatedAt: row.updatedAt,
    }));
}
