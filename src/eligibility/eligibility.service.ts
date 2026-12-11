import { Injectable, Logger } from '@nestjs/common';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden, unavailable } from '../http/api-problem.js';
import { decodeCursor, paginate, type Page } from '../http/cursor.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import { QrKeyring } from '../qr/qr-keyring.js';
import { formatSangamId, yearInTimeZone } from '../registrations/identifiers.js';
import type { EligibilityDecisionBody, RegistrationListQuery } from './eligibility.schemas.js';
import {
  EligibilityRepository,
  type EligibilityRow,
  type EligibilityUnitOfWork,
  type RegistrationListRow,
} from './eligibility.repository.js';

/** Held only by system administrators; organizers and volunteers are refused. */
export const ELIGIBILITY_PERMISSION = 'eligibility.decide';

export type QrCredentialStatus = 'active' | 'not_issued';

export interface EligibilityDecisionResponse {
  registrationId: string;
  participantId: string;
  eligibility: string;
  sangamId: string | null;
  sangamIdAssignedAt: string | null;
  qrCredentialStatus: QrCredentialStatus;
  decidedAt: string;
}

/** Identification fields only; contact, accessibility, and emergency data are never listed. */
export interface RegistrationListItem {
  registrationId: string;
  registrationReference: string;
  registrationType: string;
  participantId: string;
  displayName: string;
  sangamId: string | null;
  eligibility: string;
  qrCredentialStatus: QrCredentialStatus;
  submittedAt: string | null;
  decidedAt: string | null;
}

@Injectable()
export class EligibilityService {
  private readonly logger = new Logger(EligibilityService.name);

  constructor(
    private readonly repository: EligibilityRepository,
    private readonly keyring: QrKeyring,
  ) {}

  /** Lets the administrator find the registration and participant ids that a decision needs. */
  async listRegistrations(input: {
    actor: Actor;
    editionId: string;
    query: RegistrationListQuery;
  }): Promise<{ data: RegistrationListItem[]; page: Page }> {
    if (!hasEditionPermission(input.actor, ELIGIBILITY_PERMISSION, input.editionId)) throw forbidden();
    const afterId = decodeCursor(input.query.cursor);
    const rows = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        if (!(await unit.editionExists(input.editionId))) {
          throw new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        return unit.listRegistrations({
          editionId: input.editionId,
          eligibility: input.query.eligibility ?? null,
          registrationType: input.query.registrationType ?? null,
          afterId,
          limit: input.query.limit + 1,
        });
      }),
    );
    const { items, page } = paginate(rows, input.query.limit, (row) => row.eligibilityId);
    return { data: items.map(toListItem), page };
  }

  /**
   * Records one person's eligibility on one registration. The first `eligible` decision for a
   * participant assigns the next sequential Sangam ID in the same transaction; later decisions reuse it.
   */
  async decide(input: {
    actor: Actor;
    registrationId: string;
    participantId: string;
    body: EligibilityDecisionBody;
    idempotencyKey: string;
    requestId: string;
  }): Promise<{ data: EligibilityDecisionResponse }> {
    if (!input.actor.permissions.has(ELIGIBILITY_PERMISSION)) throw forbidden();
    const fingerprint = requestFingerprint({
      registrationId: input.registrationId,
      participantId: input.participantId,
      body: { ...input.body, reasonCode: input.body.reasonCode ?? null },
    });
    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: 'eligibility.decide', actorUserId: input.actor.userId, key: input.idempotencyKey },
          fingerprint,
          async () => {
            const body = await this.apply(unit, input);
            return {
              status: 200,
              body,
              resourceType: 'registration_participant_eligibility',
              resourceId: null,
            };
          },
        ),
      ),
    );
    return result.body;
  }

  private async apply(
    unit: EligibilityUnitOfWork,
    input: {
      actor: Actor;
      registrationId: string;
      participantId: string;
      body: EligibilityDecisionBody;
      requestId: string;
    },
  ): Promise<{ data: EligibilityDecisionResponse }> {
    const row = await unit.lockEligibility(input.registrationId, input.participantId);
    // Out-of-scope rows look missing so callers cannot probe other editions.
    if (!row || !hasEditionPermission(input.actor, ELIGIBILITY_PERMISSION, row.editionId)) {
      throw new ApiProblem(404, 'NOT_FOUND', 'Not found', 'This participant registration was not found.');
    }
    if (row.status !== input.body.expectedStatus) {
      throw new ApiProblem(409, 'STATUS_CONFLICT', 'Status changed', 'The eligibility status has changed. Reload and try again.');
    }
    if (row.status === input.body.decision) {
      throw new ApiProblem(
        422,
        'DOMAIN_RULE_VIOLATION',
        'No change',
        `This participant is already ${row.status}.`,
      );
    }

    const decidedAt = await unit.recordDecision(row.id, {
      status: input.body.decision,
      decidedByUserId: input.actor.userId,
      reasonCode: input.body.reasonCode ?? null,
    });

    let sangamId = row.sangamId;
    let assignedAt = row.sangamIdAssignedAt;
    const assignNow = input.body.decision === 'eligible' && sangamId === null;
    if (assignNow) {
      const assigned = await this.assignSangamId(unit, row, decidedAt);
      sangamId = assigned.sangamId;
      assignedAt = assigned.assignedAt;
    }

    let credential = await unit.qrCredentials.findActive(row.participantId, row.editionId);
    const issueCredential = input.body.decision === 'eligible' && credential === null;
    if (issueCredential) {
      // The participant row is locked, so no other decision can issue for this person concurrently.
      credential = await unit.qrCredentials.insert({
        participantId: row.participantId,
        editionId: row.editionId,
        wrappedKey: this.keyring.newWrappedKey(),
      });
      if (!credential) throw new Error('QR credential insert conflicted under the participant lock.');
    }

    await unit.audit.insert({
      actorUserId: input.actor.userId,
      actorRoleKey: actingRoleKey(input.actor, ELIGIBILITY_PERMISSION),
      action: 'eligibility.decided',
      resourceType: 'registration_participant_eligibility',
      resourceId: row.id,
      editionId: row.editionId,
      requestId: input.requestId,
      changeSummary: {
        fromStatus: row.status,
        toStatus: input.body.decision,
        reasonCode: input.body.reasonCode ?? null,
        sangamIdAssigned: assignNow,
        qrCredentialIssued: issueCredential,
      },
    });

    return {
      data: {
        registrationId: row.registrationId,
        participantId: row.participantId,
        eligibility: input.body.decision,
        sangamId,
        sangamIdAssignedAt: assignedAt ? assignedAt.toISOString() : null,
        qrCredentialStatus: credential ? 'active' : 'not_issued',
        decidedAt: decidedAt.toISOString(),
      },
    };
  }

  private async assignSangamId(
    unit: EligibilityUnitOfWork,
    row: EligibilityRow,
    decidedAt: Date,
  ): Promise<{ sangamId: string; assignedAt: Date }> {
    const year = yearInTimeZone(row.editionStartsAt ?? decidedAt, row.editionTimeZone);
    const sequence = await unit.nextSangamIdNumber(year);
    try {
      return await unit.assignSangamId(row.participantId, formatSangamId(year, sequence));
    } catch (error) {
      // Only an ID written outside the counter can collide; the transaction is aborted, so fail closed.
      if (!isUniqueViolation(error)) throw error;
      this.logger.error('Sangam ID counter is behind an existing ID.');
      throw unavailable('Eligibility decisions are temporarily unavailable.', false);
    }
  }
}

function toListItem(row: RegistrationListRow): RegistrationListItem {
  return {
    registrationId: row.registrationId,
    registrationReference: row.registrationReference,
    registrationType: row.registrationType,
    participantId: row.participantId,
    displayName: row.displayName,
    sangamId: row.sangamId,
    eligibility: row.eligibility,
    qrCredentialStatus: row.hasActiveCredential ? 'active' : 'not_issued',
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}
