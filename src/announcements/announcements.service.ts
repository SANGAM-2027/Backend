import { Injectable } from '@nestjs/common';
import { actingRoleKey, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import type { AnnouncementRow } from './announcements.repository.js';
import { AnnouncementsRepository } from './announcements.repository.js';
import type { CreateAnnouncementBody, UpdateAnnouncementBody } from './announcements.schemas.js';

export const ANNOUNCEMENT_PERMISSION = 'system.manage';
/** The marquee shows at most this many announcements. */
export const ACTIVE_ANNOUNCEMENT_LIMIT = 10;
/** The admin list returns the newest announcements up to this many. */
export const ADMIN_ANNOUNCEMENT_LIMIT = 100;

export type AnnouncementStatus = 'active' | 'inactive' | 'expired';

export interface PublicAnnouncement {
  id: string;
  message: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface AdminAnnouncement extends PublicAnnouncement {
  isActive: boolean;
  status: AnnouncementStatus;
  createdByUserId: string | null;
  updatedAt: string;
}

@Injectable()
export class AnnouncementsService {
  constructor(private readonly repository: AnnouncementsRepository) {}

  /** Public: the announcements the website shows right now, newest first. */
  async listActive(): Promise<{ data: PublicAnnouncement[] }> {
    const rows = await inTransaction(() => this.repository.listActive(ACTIVE_ANNOUNCEMENT_LIMIT));
    return { data: rows.map(toPublic) };
  }

  async listAll(input: { actor: Actor }): Promise<{ data: AdminAnnouncement[] }> {
    authorize(input.actor);
    const rows = await inTransaction(() => this.repository.transaction((unit) => unit.listAll(ADMIN_ANNOUNCEMENT_LIMIT)));
    const now = new Date();
    return { data: rows.map((row) => toAdmin(row, now)) };
  }

  async create(input: { actor: Actor; body: CreateAnnouncementBody; requestId: string }): Promise<{ data: AdminAnnouncement }> {
    const { actor, body } = input;
    authorize(actor);
    const now = new Date();
    requireFutureExpiry(body.expiresAt, now);

    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const row = await unit.insert({
          message: body.message,
          isActive: body.isActive ?? true,
          expiresAt: body.expiresAt ?? null,
          createdByUserId: actor.userId,
        });
        await unit.audit.insert({
          actorUserId: actor.userId,
          actorRoleKey: actingRoleKey(actor, ANNOUNCEMENT_PERMISSION),
          action: 'announcement.created',
          resourceType: 'announcement',
          resourceId: row.id,
          editionId: null,
          requestId: input.requestId,
          changeSummary: { isActive: row.isActive, hasExpiry: row.expiresAt !== null, messageLength: row.message.length },
        });
        return { data: toAdmin(row, now) };
      }),
    );
  }

  async update(input: {
    actor: Actor;
    announcementId: string;
    body: UpdateAnnouncementBody;
    requestId: string;
  }): Promise<{ data: AdminAnnouncement }> {
    const { actor, body } = input;
    authorize(actor);
    const now = new Date();
    requireFutureExpiry(body.expiresAt, now);

    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const row = await unit.update(input.announcementId, body);
        if (!row) throw notFound();
        const fields = (['message', 'isActive', 'expiresAt'] as const).filter((field) => body[field] !== undefined);
        await unit.audit.insert({
          actorUserId: actor.userId,
          actorRoleKey: actingRoleKey(actor, ANNOUNCEMENT_PERMISSION),
          action: 'announcement.updated',
          resourceType: 'announcement',
          resourceId: row.id,
          editionId: null,
          requestId: input.requestId,
          changeSummary: { fields, isActive: row.isActive, hasExpiry: row.expiresAt !== null },
        });
        return { data: toAdmin(row, now) };
      }),
    );
  }

  async delete(input: { actor: Actor; announcementId: string; requestId: string }): Promise<void> {
    const { actor } = input;
    authorize(actor);
    await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        if (!(await unit.delete(input.announcementId))) throw notFound();
        await unit.audit.insert({
          actorUserId: actor.userId,
          actorRoleKey: actingRoleKey(actor, ANNOUNCEMENT_PERMISSION),
          action: 'announcement.deleted',
          resourceType: 'announcement',
          resourceId: input.announcementId,
          editionId: null,
          requestId: input.requestId,
          changeSummary: {},
        });
      }),
    );
  }
}

/** An expired announcement reads as expired even while switched on, so the admin knows to change the expiry. */
export function announcementStatus(row: Pick<AnnouncementRow, 'isActive' | 'expiresAt'>, now: Date): AnnouncementStatus {
  if (row.expiresAt !== null && row.expiresAt <= now) return 'expired';
  return row.isActive ? 'active' : 'inactive';
}

function authorize(actor: Actor): void {
  if (!actor.permissions.has(ANNOUNCEMENT_PERMISSION)) throw forbidden();
}

function requireFutureExpiry(expiresAt: Date | null | undefined, now: Date): void {
  if (expiresAt && expiresAt <= now) {
    const detail = 'The expiry must be in the future. Switch the announcement off to hide it now.';
    throw new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Announcement not allowed', detail, [
      { field: 'expiresAt', code: 'DOMAIN_RULE_VIOLATION', message: detail },
    ]);
  }
}

function notFound(): ApiProblem {
  return new ApiProblem(404, 'ANNOUNCEMENT_NOT_FOUND', 'Announcement not found', 'This announcement was not found.');
}

function toPublic(row: AnnouncementRow): PublicAnnouncement {
  return {
    id: row.id,
    message: row.message,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toAdmin(row: AnnouncementRow, now: Date): AdminAnnouncement {
  return {
    ...toPublic(row),
    isActive: row.isActive,
    status: announcementStatus(row, now),
    createdByUserId: row.createdByUserId,
    updatedAt: row.updatedAt.toISOString(),
  };
}
