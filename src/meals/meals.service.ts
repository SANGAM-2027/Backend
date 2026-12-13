import { Injectable } from '@nestjs/common';
import type { AuditSummary } from '../audit/audit.store.js';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { decodeCursor, paginate, type Page } from '../http/cursor.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import type {
  CreateMealServiceBody,
  CreateStationBody,
  IssueEntitlementsBody,
  ListMealServicesQuery,
  ListStationsQuery,
  UpdateMealServiceBody,
} from './meals.schemas.js';
import { MealsRepository, type MealServiceRow, type MealsUnitOfWork, type StationRow } from './meals.repository.js';

export const MEAL_MANAGE = 'meal.manage';
export const ENTITLEMENT_ISSUE = 'food.entitlement.issue';

const TRANSITIONS: Record<string, readonly string[]> = { draft: ['open', 'cancelled'], open: ['closed', 'cancelled'] };
const ISSUABLE_STATUSES = new Set(['draft', 'open']);

export interface MealServiceResponse {
  mealServiceId: string;
  editionId: string;
  serviceKey: string;
  mealPeriod: string;
  serviceDate: string;
  startsAt: string | null;
  endsAt: string | null;
  locationName: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface StationResponse {
  stationId: string;
  mealServiceId: string;
  stationCode: string;
  displayName: string;
  status: string;
}

export type SkipReason = 'already_issued' | 'not_eligible';

export interface EntitlementIssueResponse {
  created: { participantId: string; entitlementIds: string[]; status: 'active' }[];
  skipped: { participantId: string; reason: SkipReason }[];
  createdCount: number;
  skippedCount: number;
}

@Injectable()
export class MealsService {
  constructor(private readonly repository: MealsRepository) {}

  async createMealService(input: { actor: Actor; body: CreateMealServiceBody; requestId: string }): Promise<MealServiceResponse> {
    if (!hasEditionPermission(input.actor, MEAL_MANAGE, input.body.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const editionStatus = await unit.editionStatus(input.body.editionId);
        if (editionStatus === null) {
          throw new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        if (editionStatus === 'closed') {
          throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Edition closed', 'Meal services cannot be added to a closed edition.');
        }
        const inserted = await unit.insertMealService({
          editionId: input.body.editionId,
          serviceKey: input.body.serviceKey,
          mealPeriod: input.body.mealPeriod,
          serviceDate: input.body.serviceDate,
          startsAt: input.body.startsAt ?? null,
          endsAt: input.body.endsAt ?? null,
          locationName: input.body.locationName ?? null,
        });
        if ('conflict' in inserted) {
          throw inserted.conflict === 'service_key'
            ? new ApiProblem(409, 'SERVICE_KEY_EXISTS', 'Service key taken', 'This edition already uses that service key.')
            : new ApiProblem(409, 'MEAL_SERVICE_EXISTS', 'Meal service exists', 'This edition already has that meal on that date.');
        }
        await this.audit(unit, input.actor, MEAL_MANAGE, input.requestId, 'meal_service.created', inserted.row, {
          serviceKey: inserted.row.serviceKey,
          mealPeriod: inserted.row.mealPeriod,
          serviceDate: inserted.row.serviceDate,
        });
        return toMealService(inserted.row);
      }),
    );
  }

  async listMealServices(input: { actor: Actor; query: ListMealServicesQuery }): Promise<{ data: MealServiceResponse[]; page: Page }> {
    if (!hasEditionPermission(input.actor, MEAL_MANAGE, input.query.editionId)) throw forbidden();
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction((unit) => unit.listMealServices(input.query.editionId, afterId, input.query.limit + 1)),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.id);
    return { data: items.map(toMealService), page };
  }

  async listStations(input: {
    actor: Actor;
    mealServiceId: string;
    query: ListStationsQuery;
  }): Promise<{ data: StationResponse[]; page: Page }> {
    if (!input.actor.permissions.has(MEAL_MANAGE)) throw forbidden();
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const service = await unit.findMealService(input.mealServiceId);
        if (!service || !hasEditionPermission(input.actor, MEAL_MANAGE, service.editionId)) {
          throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This meal service was not found.');
        }
        return unit.listStations(service.id, afterId, input.query.limit + 1);
      }),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.id);
    return { data: items.map(toStation), page };
  }

  async updateStatus(input: {
    actor: Actor;
    mealServiceId: string;
    body: UpdateMealServiceBody;
    requestId: string;
  }): Promise<MealServiceResponse> {
    if (!input.actor.permissions.has(MEAL_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const service = await this.lockInScope(unit, input.actor, MEAL_MANAGE, input.mealServiceId);
        if (service.status !== input.body.expectedStatus) {
          throw new ApiProblem(409, 'STATUS_CONFLICT', 'Status changed', 'The meal service status has changed. Reload and try again.');
        }
        if (!TRANSITIONS[service.status]?.includes(input.body.status)) {
          throw new ApiProblem(
            422,
            'INVALID_STATUS_TRANSITION',
            'Status change not allowed',
            `A ${service.status} meal service cannot become ${input.body.status}.`,
          );
        }
        const updated = await unit.updateMealServiceStatus(service.id, input.body.status);
        await this.audit(unit, input.actor, MEAL_MANAGE, input.requestId, 'meal_service.status_changed', updated, {
          fromStatus: service.status,
          toStatus: updated.status,
        });
        return toMealService(updated);
      }),
    );
  }

  async createStation(input: {
    actor: Actor;
    mealServiceId: string;
    body: CreateStationBody;
    requestId: string;
  }): Promise<StationResponse> {
    if (!input.actor.permissions.has(MEAL_MANAGE)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const service = await this.lockInScope(unit, input.actor, MEAL_MANAGE, input.mealServiceId);
        if (!ISSUABLE_STATUSES.has(service.status)) {
          throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Service ended', `Stations cannot be added to a ${service.status} meal service.`);
        }
        const station = await unit.insertStation(service.id, input.body.stationCode, input.body.displayName);
        if (!station) {
          throw new ApiProblem(409, 'STATION_CODE_EXISTS', 'Station code taken', 'This meal service already has that station code.');
        }
        await unit.audit.insert({
          actorUserId: input.actor.userId,
          actorRoleKey: actingRoleKey(input.actor, MEAL_MANAGE),
          action: 'service_station.created',
          resourceType: 'service_station',
          resourceId: station.id,
          editionId: service.editionId,
          requestId: input.requestId,
          changeSummary: { mealServiceId: service.id, stationCode: station.stationCode },
        });
        return toStation(station);
      }),
    );
  }

  /**
   * Issues one active entitlement per eligible participant. Pending or denied participants and
   * ids that are not participants (staff and scanner accounts) are reported as `not_eligible`.
   */
  async issueEntitlements(input: {
    actor: Actor;
    mealServiceId: string;
    body: IssueEntitlementsBody;
    idempotencyKey: string;
    requestId: string;
  }): Promise<{ status: number; body: { data: EntitlementIssueResponse } }> {
    if (!input.actor.permissions.has(ENTITLEMENT_ISSUE)) throw forbidden();
    const requested =
      input.body.participants?.map((item) => ({
        participantId: item.participantId.toLowerCase(),
        registrationId: item.registrationId?.toLowerCase() ?? null,
        quantity: item.quantity,
      })) ?? null;
    if (requested?.some((item) => item.quantity !== 1)) {
      throw new ApiProblem(422, 'QUANTITY_NOT_ALLOWED', 'Quantity not allowed', 'Each participant receives exactly one meal per service.');
    }
    const registrationTypes = input.body.rule?.registrationTypes ? [...new Set(input.body.rule.registrationTypes)].sort() : null;
    const fingerprint = requestFingerprint({ mealServiceId: input.mealServiceId, requested, registrationTypes });

    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: 'food.entitlement.issue', actorUserId: input.actor.userId, key: input.idempotencyKey },
          fingerprint,
          async () => {
            const service = await this.lockInScope(unit, input.actor, ENTITLEMENT_ISSUE, input.mealServiceId);
            if (!ISSUABLE_STATUSES.has(service.status)) {
              throw new ApiProblem(
                422,
                'SERVICE_NOT_ISSUABLE',
                'Service not issuable',
                `Entitlements cannot be issued for a ${service.status} meal service.`,
              );
            }
            const rows = await unit.issueEntitlements({
              mealServiceId: service.id,
              editionId: service.editionId,
              issuedByUserId: input.actor.userId,
              requested: requested?.map(({ participantId, registrationId }) => ({ participantId, registrationId })) ?? null,
              registrationTypes,
            });
            const created: EntitlementIssueResponse['created'] = [];
            const skipped: EntitlementIssueResponse['skipped'] = [];
            for (const row of rows) {
              if (row.entitlementId) created.push({ participantId: row.participantId, entitlementIds: [row.entitlementId], status: 'active' });
              else skipped.push({ participantId: row.participantId, reason: 'already_issued' });
            }
            const candidates = new Set(rows.map((row) => row.participantId));
            for (const item of requested ?? []) {
              if (!candidates.has(item.participantId)) skipped.push({ participantId: item.participantId, reason: 'not_eligible' });
            }
            await unit.audit.insert({
              actorUserId: input.actor.userId,
              actorRoleKey: actingRoleKey(input.actor, ENTITLEMENT_ISSUE),
              action: 'food_entitlements.issued',
              resourceType: 'meal_service',
              resourceId: service.id,
              editionId: service.editionId,
              requestId: input.requestId,
              changeSummary: {
                mode: requested ? 'participants' : 'rule',
                createdCount: created.length,
                skippedCount: skipped.length,
              },
            });
            return {
              status: 201,
              body: {
                data: { created, skipped, createdCount: created.length, skippedCount: skipped.length },
              },
              resourceType: 'meal_service',
              resourceId: service.id,
            };
          },
        ),
      ),
    );
    return { status: result.replayed ? 200 : result.status, body: result.body };
  }

  /** Out-of-scope services look missing so organizers cannot probe other editions. */
  private async lockInScope(unit: MealsUnitOfWork, actor: Actor, permission: string, mealServiceId: string): Promise<MealServiceRow> {
    const service = await unit.lockMealService(mealServiceId);
    if (!service || !hasEditionPermission(actor, permission, service.editionId)) {
      throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This meal service was not found.');
    }
    return service;
  }

  private audit(
    unit: MealsUnitOfWork,
    actor: Actor,
    permission: string,
    requestId: string,
    action: string,
    service: MealServiceRow,
    changeSummary: AuditSummary,
  ): Promise<string> {
    return unit.audit.insert({
      actorUserId: actor.userId,
      actorRoleKey: actingRoleKey(actor, permission),
      action,
      resourceType: 'meal_service',
      resourceId: service.id,
      editionId: service.editionId,
      requestId,
      changeSummary,
    });
  }
}

function toMealService(row: MealServiceRow): MealServiceResponse {
  return {
    mealServiceId: row.id,
    editionId: row.editionId,
    serviceKey: row.serviceKey,
    mealPeriod: row.mealPeriod,
    serviceDate: row.serviceDate,
    startsAt: row.startsAt ? row.startsAt.toISOString() : null,
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    locationName: row.locationName,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStation(row: StationRow): StationResponse {
  return {
    stationId: row.id,
    mealServiceId: row.mealServiceId,
    stationCode: row.stationCode,
    displayName: row.displayName,
    status: row.status,
  };
}
