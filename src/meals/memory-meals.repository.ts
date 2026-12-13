import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import {
  MemoryAuditStore,
  MemoryDatabase,
  MemoryIdempotencyStore,
  type MemoryMealService,
  type MemoryState,
} from '../database/memory-database.js';
import type { IdempotencyStore } from '../idempotency/idempotency.store.js';
import {
  MealsRepository,
  type EntitlementIssue,
  type EntitlementIssueRow,
  type MealServiceInsert,
  type MealServiceRow,
  type MealsUnitOfWork,
  type NewMealService,
  type StationRow,
} from './meals.repository.js';

const TRANSITIONS: Record<string, string[]> = { draft: ['open', 'cancelled'], open: ['closed', 'cancelled'] };

/** In-memory persistence for unit and HTTP tests. Production uses PgMealsRepository. */
export class MemoryMealsRepository extends MealsRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: MealsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryMealsUnit(state)));
  }
}

class MemoryMealsUnit implements MealsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.idempotency = new MemoryIdempotencyStore(state);
    this.audit = new MemoryAuditStore(state);
  }

  async editionStatus(editionId: string): Promise<string | null> {
    return this.state.editions.find((row) => row.id === editionId)?.status ?? null;
  }

  async insertMealService(input: NewMealService): Promise<MealServiceInsert> {
    const sameEdition = this.state.mealServices.filter((row) => row.editionId === input.editionId);
    if (sameEdition.some((row) => row.serviceKey === input.serviceKey)) return { conflict: 'service_key' };
    if (sameEdition.some((row) => row.serviceDate === input.serviceDate && row.mealPeriod === input.mealPeriod)) {
      return { conflict: 'period' };
    }
    const now = new Date();
    const row: MemoryMealService = { id: randomUUID(), ...input, status: 'draft', createdAt: now, updatedAt: now };
    this.state.mealServices.push(row);
    return { row: { ...row } };
  }

  async lockMealService(mealServiceId: string): Promise<MealServiceRow | null> {
    const row = this.state.mealServices.find((item) => item.id === mealServiceId);
    return row ? { ...row } : null;
  }

  async findMealService(mealServiceId: string): Promise<MealServiceRow | null> {
    return this.lockMealService(mealServiceId);
  }

  async listMealServices(editionId: string, afterId: string | null, limit: number): Promise<MealServiceRow[]> {
    return this.state.mealServices
      .filter((row) => row.editionId === editionId && (afterId === null || row.id > afterId))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((row) => ({ ...row }));
  }

  async listStations(mealServiceId: string, afterId: string | null, limit: number): Promise<StationRow[]> {
    return this.state.stations
      .filter((row) => row.mealServiceId === mealServiceId && (afterId === null || row.id > afterId))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map(({ id, stationCode, displayName, status, createdAt }) => ({ id, mealServiceId, stationCode, displayName, status, createdAt }));
  }

  async updateMealServiceStatus(mealServiceId: string, status: string): Promise<MealServiceRow> {
    const row = this.state.mealServices.find((item) => item.id === mealServiceId);
    if (!row) throw new Error('Meal service update did not return a row.');
    if (row.status !== status && !TRANSITIONS[row.status]?.includes(status)) {
      // Mirrors the meal_services_status_lifecycle trigger.
      throw Object.assign(new Error('meal service status cannot move'), { code: '23514' });
    }
    row.status = status;
    row.updatedAt = new Date();
    return { ...row };
  }

  async insertStation(mealServiceId: string, stationCode: string, displayName: string): Promise<StationRow | null> {
    if (this.state.stations.some((row) => row.mealServiceId === mealServiceId && row.stationCode === stationCode)) return null;
    const service = this.state.mealServices.find((row) => row.id === mealServiceId);
    if (!service) throw new Error('Station insert references a missing meal service.');
    const row = {
      id: randomUUID(),
      editionId: service.editionId,
      mealServiceId,
      stationCode,
      displayName,
      status: 'active',
      createdAt: new Date(),
    };
    this.state.stations.push(row);
    return { id: row.id, mealServiceId, stationCode, displayName, status: row.status, createdAt: row.createdAt };
  }

  async issueEntitlements(input: EntitlementIssue): Promise<EntitlementIssueRow[]> {
    const candidates = new Map<string, string>();
    const decisions = this.state.eligibility
      .filter((row) => row.status === 'eligible')
      .map((row) => ({ row, registration: this.state.registrations.find((item) => item.id === row.registrationId) }))
      .filter(({ registration }) => registration?.editionId === input.editionId)
      .sort((a, b) => a.registration!.submittedAt.getTime() - b.registration!.submittedAt.getTime());
    for (const { row, registration } of decisions) {
      if (candidates.has(row.participantId)) continue;
      if (input.requested === null) {
        if (input.registrationTypes && !input.registrationTypes.includes(registration!.registrationType)) continue;
      } else if (
        !input.requested.some(
          (item) =>
            item.participantId === row.participantId && (item.registrationId === null || item.registrationId === row.registrationId),
        )
      ) {
        continue;
      }
      candidates.set(row.participantId, row.registrationId);
    }

    return [...candidates.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([participantId, registrationId]) => {
        const held = this.state.foodEntitlements.some(
          (row) => row.mealServiceId === input.mealServiceId && row.participantId === participantId && row.status === 'active',
        );
        if (held) return { participantId, entitlementId: null };
        const id = randomUUID();
        this.state.foodEntitlements.push({
          id,
          mealServiceId: input.mealServiceId,
          participantId,
          registrationId,
          status: 'active',
          issuedAt: new Date(),
          issuedByUserId: input.issuedByUserId,
        });
        return { participantId, entitlementId: id };
      });
  }
}
