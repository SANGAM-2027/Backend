import { randomUUID } from 'node:crypto';
import type { AuditStore } from '../audit/audit.store.js';
import { MemoryAuditStore, MemoryDatabase, type MemoryState } from '../database/memory-database.js';
import {
  VolunteersRepository,
  type AssignmentRow,
  type NewAssignment,
  type OwnAssignmentRow,
  type VolunteerListRow,
  type VolunteerRow,
  type VolunteersUnitOfWork,
} from './volunteers.repository.js';

/** In-memory persistence for unit and HTTP tests. Production uses PgVolunteersRepository. */
export class MemoryVolunteersRepository extends VolunteersRepository {
  constructor(readonly database = new MemoryDatabase()) {
    super();
  }

  transaction<T>(work: (unit: VolunteersUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((state) => work(new MemoryVolunteersUnit(state)));
  }
}

function isOpen(row: { revokedAt: Date | null; endsAt: Date | null }, now: Date): boolean {
  return row.revokedAt === null && (row.endsAt === null || row.endsAt > now);
}

class MemoryVolunteersUnit implements VolunteersUnitOfWork {
  readonly audit: AuditStore;

  constructor(private readonly state: MemoryState) {
    this.audit = new MemoryAuditStore(state);
  }

  private holdsVolunteerRole(userId: string, editionId: string): boolean {
    return this.state.roleAssignments.some((row) => row.userId === userId && row.roleKey === 'volunteer' && row.editionId === editionId);
  }

  async findVolunteerInEdition(volunteerId: string, editionId: string): Promise<VolunteerRow | null> {
    const row = this.state.volunteerProfiles.find((item) => item.id === volunteerId);
    return row && this.holdsVolunteerRole(row.userId, editionId) ? { ...row } : null;
  }

  async findMealService(mealServiceId: string): Promise<{ id: string; editionId: string; status: string } | null> {
    const row = this.state.mealServices.find((item) => item.id === mealServiceId);
    return row ? { id: row.id, editionId: row.editionId, status: row.status } : null;
  }

  async findStation(stationId: string): Promise<{ id: string; mealServiceId: string; status: string } | null> {
    const row = this.state.stations.find((item) => item.id === stationId);
    return row?.mealServiceId ? { id: row.id, mealServiceId: row.mealServiceId, status: row.status } : null;
  }

  async hasActiveDuplicate(input: NewAssignment): Promise<boolean> {
    const now = new Date();
    return this.state.volunteerAssignments.some(
      (row) =>
        row.volunteerId === input.volunteerId &&
        row.editionId === input.editionId &&
        row.assignmentType === input.assignmentType &&
        row.mealServiceId === input.mealServiceId &&
        row.stationId === input.stationId &&
        isOpen(row, now),
    );
  }

  async insertAssignment(input: NewAssignment): Promise<AssignmentRow> {
    const row = { ...input, id: randomUUID(), assignedAt: new Date(), revokedAt: null };
    this.state.volunteerAssignments.push(row);
    return { ...input, id: row.id, assignedAt: row.assignedAt };
  }

  async listVolunteers(editionId: string, afterId: string | null, limit: number): Promise<VolunteerListRow[]> {
    const now = new Date();
    return this.state.volunteerProfiles
      .filter((row) => this.holdsVolunteerRole(row.userId, editionId) && (afterId === null || row.id > afterId))
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        displayName: row.displayName,
        status: row.status,
        activeAssignmentCount: this.state.volunteerAssignments.filter(
          (item) => item.volunteerId === row.id && item.editionId === editionId && isOpen(item, now),
        ).length,
      }));
  }

  async findProfileIdByUser(userId: string): Promise<string | null> {
    return this.state.volunteerProfiles.find((row) => row.userId === userId && row.status === 'active')?.id ?? null;
  }

  async listOwnAssignments(
    volunteerId: string,
    editionId: string | null,
    afterId: string | null,
    limit: number,
  ): Promise<OwnAssignmentRow[]> {
    const now = new Date();
    return this.state.volunteerAssignments
      .filter(
        (row) =>
          row.volunteerId === volunteerId &&
          isOpen(row, now) &&
          (editionId === null || row.editionId === editionId) &&
          (afterId === null || row.id > afterId),
      )
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((row) => {
        const service = this.state.mealServices.find((item) => item.id === row.mealServiceId);
        const station = this.state.stations.find((item) => item.id === row.stationId);
        return {
          id: row.id,
          editionId: row.editionId,
          assignmentType: row.assignmentType,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          mealService: service
            ? {
                id: service.id,
                mealPeriod: service.mealPeriod,
                serviceDate: service.serviceDate,
                status: service.status,
                locationName: service.locationName,
              }
            : null,
          station: station ? { id: station.id, displayName: station.displayName } : null,
        };
      });
  }
}
