import { Injectable, Logger } from '@nestjs/common';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden, unavailable } from '../http/api-problem.js';
import { decodeCursor, paginate, type Page } from '../http/cursor.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import type { CreateEditionBody, ListPublicEventsQuery, UpdateEditionBody, UpdateEventBody } from './editions.schemas.js';
import { EditionsRepository, type EditionRow, type EditionValues, type EventRow } from './editions.repository.js';
import { EVENT_CATALOG } from './event-catalog.js';

export interface EventResponse {
  id: string;
  editionId: string;
  key: string;
  sportKey: string;
  displayName: string;
  status: string;
  updatedAt: string;
}

export interface PublicEventResponse {
  id: string;
  editionId: string;
  key: string;
  sportKey: string;
  displayName: string;
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
}

export interface EditionResponse {
  id: string;
  editionKey: string;
  displayName: string;
  status: string;
  timeZone: string;
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
  startsAt: string | null;
  endsAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

const EDITION_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['active'],
  active: ['closed'],
  closed: [],
};

/** Allowed event status moves. Cancelled is final. */
const EVENT_TRANSITIONS: Record<string, readonly string[]> = {
  draft: ['published', 'cancelled'],
  published: ['closed', 'cancelled'],
  closed: ['published', 'cancelled'],
  cancelled: [],
};

@Injectable()
export class EditionsService {
  private readonly logger = new Logger(EditionsService.name);

  constructor(private readonly repository: EditionsRepository) {}

  /** Creates a draft edition and attaches the catalog events as drafts in one transaction. */
  async createEdition(input: {
    actor: Actor;
    body: CreateEditionBody;
    idempotencyKey: string;
    requestId: string;
  }): Promise<{ status: number; body: { data: EditionResponse & { events: EventResponse[] } } }> {
    if (!input.actor.permissions.has('system.manage')) throw forbidden();
    const fingerprint = requestFingerprint(input.body);
    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: 'edition.create', actorUserId: input.actor.userId, key: input.idempotencyKey },
          fingerprint,
          async () => {
            const edition = await unit.insertEdition({
              editionKey: input.body.editionKey,
              displayName: input.body.displayName,
              timeZone: input.body.timeZone,
              startsAt: input.body.startsAt ?? null,
              endsAt: input.body.endsAt ?? null,
            });
            if (!edition) {
              throw new ApiProblem(409, 'EDITION_KEY_EXISTS', 'Edition key exists', 'An edition with this key already exists.');
            }
            const attached = await unit.attachEvents(edition.id, EVENT_CATALOG, input.actor.userId);
            if (attached !== EVENT_CATALOG.length) {
              this.logger.error('Sports catalog is missing seeded sports; edition was not created.');
              throw unavailable('Edition setup is not available until the sports catalog is seeded.', false);
            }
            const events = await unit.listEvents(edition.id);
            await unit.audit.insert({
              actorUserId: input.actor.userId,
              actorRoleKey: actingRoleKey(input.actor, 'system.manage'),
              action: 'edition.created',
              resourceType: 'edition',
              resourceId: edition.id,
              editionId: edition.id,
              requestId: input.requestId,
              changeSummary: { editionKey: edition.editionKey, eventKeys: events.map((event) => event.key) },
            });
            return {
              status: 201,
              body: { data: { ...toEditionResponse(edition), events: events.map(toEventResponse) } },
              resourceType: 'edition',
              resourceId: edition.id,
            };
          },
        ),
      ),
    );
    return { status: result.replayed ? 200 : result.status, body: result.body };
  }

  /** Public list: published events of an edition that is no longer a draft. */
  async listPublicEvents(input: { query: ListPublicEventsQuery }): Promise<{ data: PublicEventResponse[]; page: Page }> {
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const edition = await unit.findEdition(input.query.editionId);
        if (!edition || edition.status === 'draft') throw editionNotFound();
        return unit.listPublishedEvents(edition.id, afterId, input.query.limit + 1);
      }),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.id);
    return {
      data: items.map((row) => ({
        id: row.id,
        editionId: row.editionId,
        key: row.key,
        sportKey: row.sportKey,
        displayName: row.displayName,
        registrationOpensAt: row.registrationOpensAt?.toISOString() ?? null,
        registrationClosesAt: row.registrationClosesAt?.toISOString() ?? null,
      })),
      page,
    };
  }

  async readEdition(input: {
    actor: Actor;
    editionId: string;
  }): Promise<EditionResponse & { events: EventResponse[] }> {
    if (!hasEditionPermission(input.actor, 'event.read_draft', input.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const edition = await unit.findEdition(input.editionId);
        if (!edition) throw editionNotFound();
        const events = await unit.listEvents(edition.id);
        return { ...toEditionResponse(edition), events: events.map(toEventResponse) };
      }),
    );
  }

  /**
   * Opens or closes registration and sets edition dates. Status moves draft -> active -> closed;
   * closing registration early is setting registrationClosesAt to now.
   */
  async updateEdition(input: {
    actor: Actor;
    editionId: string;
    body: UpdateEditionBody;
    requestId: string;
  }): Promise<EditionResponse> {
    if (!hasEditionPermission(input.actor, 'edition.manage', input.editionId)) throw forbidden();
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const current = await unit.lockEdition(input.editionId);
        if (!current) throw editionNotFound();
        if (current.version !== input.body.version) throw versionConflict();
        if (current.status === 'closed') {
          throw new ApiProblem(422, 'INVALID_STATUS_TRANSITION', 'Edition closed', 'A closed edition cannot be changed.');
        }

        const next: EditionValues = {
          status: input.body.status ?? current.status,
          registrationOpensAt: pick(input.body.registrationOpensAt, current.registrationOpensAt),
          registrationClosesAt: pick(input.body.registrationClosesAt, current.registrationClosesAt),
          startsAt: pick(input.body.startsAt, current.startsAt),
          endsAt: pick(input.body.endsAt, current.endsAt),
        };
        if (next.status !== current.status && !(EDITION_TRANSITIONS[current.status] ?? []).includes(next.status)) {
          throw new ApiProblem(
            422,
            'INVALID_STATUS_TRANSITION',
            'Invalid status change',
            `An edition cannot move from ${current.status} to ${next.status}.`,
          );
        }
        assertEditionWindow(next);

        const updated = await unit.updateEdition(current.id, current.version, next);
        if (!updated) throw versionConflict();
        await unit.audit.insert({
          actorUserId: input.actor.userId,
          actorRoleKey: actingRoleKey(input.actor, 'edition.manage'),
          action: 'edition.updated',
          resourceType: 'edition',
          resourceId: updated.id,
          editionId: updated.id,
          requestId: input.requestId,
          changeSummary: {
            changedFields: changedFields(current, updated),
            fromStatus: current.status,
            toStatus: updated.status,
          },
        });
        return toEditionResponse(updated);
      }),
    );
  }

  /** Publishes, closes, or cancels an event. The caller states the status it expects to replace. */
  async updateEventStatus(input: {
    actor: Actor;
    eventId: string;
    body: UpdateEventBody;
    requestId: string;
  }): Promise<EventResponse> {
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const event = await unit.lockEvent(input.eventId);
        if (!event) throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This event was not found.');
        if (!hasEditionPermission(input.actor, 'event.manage', event.editionId)) throw forbidden();
        if (event.status !== input.body.expectedStatus) {
          throw new ApiProblem(409, 'STATUS_CONFLICT', 'Status changed', 'The event status has changed. Reload and try again.');
        }
        if (event.editionStatus === 'closed') {
          throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Edition closed', 'Events in a closed edition cannot change.');
        }
        if (!(EVENT_TRANSITIONS[event.status] ?? []).includes(input.body.status)) {
          throw new ApiProblem(
            422,
            'INVALID_STATUS_TRANSITION',
            'Invalid status change',
            `An event cannot move from ${event.status} to ${input.body.status}.`,
          );
        }
        const updated = await unit.updateEventStatus(event.id, input.body.status);
        await unit.audit.insert({
          actorUserId: input.actor.userId,
          actorRoleKey: actingRoleKey(input.actor, 'event.manage'),
          action: 'event.status_changed',
          resourceType: 'event',
          resourceId: updated.id,
          editionId: updated.editionId,
          requestId: input.requestId,
          changeSummary: { eventKey: updated.key, fromStatus: event.status, toStatus: updated.status },
        });
        return toEventResponse(updated);
      }),
    );
  }
}

function pick(next: Date | null | undefined, current: Date | null): Date | null {
  return next === undefined ? current : next;
}

function assertEditionWindow(values: EditionValues): void {
  if (values.status === 'active' && (!values.registrationOpensAt || !values.registrationClosesAt)) {
    throw new ApiProblem(
      422,
      'DOMAIN_RULE_VIOLATION',
      'Registration window required',
      'Set registrationOpensAt and registrationClosesAt before opening the edition.',
      [{ field: 'registrationClosesAt', code: 'REQUIRED', message: 'Both registration window bounds are required.' }],
    );
  }
  if (values.registrationOpensAt && values.registrationClosesAt && values.registrationOpensAt > values.registrationClosesAt) {
    throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Invalid registration window', 'Registration cannot close before it opens.', [
      { field: 'registrationClosesAt', code: 'OUT_OF_RANGE', message: 'Registration cannot close before it opens.' },
    ]);
  }
  if (values.startsAt && values.endsAt && values.startsAt > values.endsAt) {
    throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Invalid edition dates', 'The edition cannot end before it starts.', [
      { field: 'endsAt', code: 'OUT_OF_RANGE', message: 'The edition cannot end before it starts.' },
    ]);
  }
}

function changedFields(before: EditionRow, after: EditionRow): string[] {
  const fields: (keyof EditionValues)[] = ['status', 'registrationOpensAt', 'registrationClosesAt', 'startsAt', 'endsAt'];
  return fields.filter((field) => iso(before[field]) !== iso(after[field]));
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function editionNotFound(): ApiProblem {
  return new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
}

function versionConflict(): ApiProblem {
  return new ApiProblem(409, 'VERSION_CONFLICT', 'Edition changed', 'The edition has changed. Reload and try again.');
}

export function toEditionResponse(row: EditionRow): EditionResponse {
  return {
    id: row.id,
    editionKey: row.editionKey,
    displayName: row.displayName,
    status: row.status,
    timeZone: row.timeZone,
    registrationOpensAt: iso(row.registrationOpensAt),
    registrationClosesAt: iso(row.registrationClosesAt),
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toEventResponse(row: EventRow): EventResponse {
  return {
    id: row.id,
    editionId: row.editionId,
    key: row.key,
    sportKey: row.sportKey,
    displayName: row.displayName,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
  };
}
