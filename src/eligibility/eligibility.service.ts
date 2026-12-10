import { Injectable, Logger } from '@nestjs/common';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden, unavailable } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import { formatSangamId, yearInTimeZone } from '../registrations/identifiers.js';
import type { EligibilityDecisionBody } from './eligibility.schemas.js';
import { EligibilityRepository, type EligibilityRow, type EligibilityUnitOfWork } from './eligibility.repository.js';

/** Held only by system administrators; organizers and volunteers are refused. */
export const ELIGIBILITY_PERMISSION = 'eligibility.decide';

export interface EligibilityDecisionResponse {
  registrationId: string;
  participantId: string;
  eligibility: string;
  sangamId: string | null;
  sangamIdAssignedAt: string | null;
  qrCredentialStatus: 'not_issued';
  decidedAt: string;
}

@Injectable()
export class EligibilityService {
  private readonly logger = new Logger(EligibilityService.name);

  constructor(private readonly repository: EligibilityRepository) {}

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
      },
    });

    return {
      data: {
        registrationId: row.registrationId,
        participantId: row.participantId,
        eligibility: input.body.decision,
        sangamId,
        sangamIdAssignedAt: assignedAt ? assignedAt.toISOString() : null,
        qrCredentialStatus: 'not_issued',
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

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}
