import { Injectable } from '@nestjs/common';
import type { Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import { scanDigest } from '../qr/qr-codes.js';
import { QrKeyring } from '../qr/qr-keyring.js';
import type { RedemptionBody, VerificationBody } from './scanner.schemas.js';
import { ScannerRepository, type ScanParticipant, type ScannerAssignment, type ScannerUnitOfWork } from './scanner.repository.js';

export const SCAN_VERIFY = 'scan.verify';
export const REDEMPTION_CREATE = 'food.redemption.create';

/** Both routes write scan_attempts, whose client event ids are unique per scanner across purposes. */
const IDEMPOTENCY_SCOPE = 'scanner';

export type VerificationResult = 'valid' | 'invalid' | 'revoked' | 'ineligible' | 'denied';
export type RedemptionResult =
  | 'redeemed'
  | 'already_redeemed'
  | 'invalid'
  | 'revoked'
  | 'ineligible'
  | 'not_entitled'
  | 'service_not_open'
  | 'denied';

export interface VerificationResponse {
  scanAttemptId: string;
  result: VerificationResult;
  purpose: 'identity_verify';
  entryChannel: 'qr' | 'manual';
  participant: ScanParticipant | null;
  checkedAt: string;
  serverConfirmed: true;
}

export interface RedemptionResponse {
  scanAttemptId: string;
  result: RedemptionResult;
  serverConfirmed: true;
  entryChannel: 'qr' | 'manual';
  mealServiceId: string;
  mealPeriod: string | null;
  redemptionId: string | null;
  entitlementId: string | null;
  redeemedAt: string | null;
  stationName: string | null;
  redeemedBySameVolunteer: boolean | null;
  participant: ScanParticipant | null;
  checkedAt: string;
}

type Resolution =
  | { kind: 'resolved'; participantId: string; credentialId: string | null; editionId: string }
  | { kind: 'invalid' | 'revoked'; participantId: string | null; credentialId: string | null };

type ScanBody = VerificationBody | RedemptionBody;

@Injectable()
export class ScannerService {
  constructor(
    private readonly repository: ScannerRepository,
    private readonly keyring: QrKeyring,
  ) {}

  /** Identity check only. It never redeems food, and its result is not permission to redeem. */
  async verify(input: { actor: Actor; body: VerificationBody; idempotencyKey: string }): Promise<{ data: VerificationResponse }> {
    if (!input.actor.permissions.has(SCAN_VERIFY)) throw forbidden();
    return this.runScan(input, 'qr.verifications', (unit) => this.verifyOnce(unit, input.actor, input.body));
  }

  /** Redeems the participant's one active entitlement for the meal service at most once. */
  async redeem(input: {
    actor: Actor;
    body: RedemptionBody;
    idempotencyKey: string;
  }): Promise<{ data: RedemptionResponse }> {
    if (!input.actor.permissions.has(REDEMPTION_CREATE)) throw forbidden();
    return this.runScan(input, 'food.redemptions', (unit) => this.redeemOnce(unit, input.actor, input.body, input.idempotencyKey));
  }

  /**
   * A caller without a matching assignment still gets a committed `denied` attempt; the 403 is
   * stored for replay and raised after the transaction commits.
   */
  private async runScan<T extends { scanAttemptId: string }>(
    input: { actor: Actor; body: ScanBody; idempotencyKey: string },
    route: string,
    work: (unit: ScannerUnitOfWork) => Promise<T>,
  ): Promise<{ data: T }> {
    if (input.idempotencyKey !== input.body.clientEventId.toLowerCase()) {
      throw new ApiProblem(400, 'VALIDATION_ERROR', 'Request validation failed', 'One or more fields need correction.', [
        { field: 'Idempotency-Key', code: 'MISMATCH', message: 'Idempotency-Key must equal clientEventId.' },
      ]);
    }
    const fingerprint = requestFingerprint({ route, body: input.body });
    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: IDEMPOTENCY_SCOPE, actorUserId: input.actor.userId, key: input.idempotencyKey },
          fingerprint,
          async () => {
            const data = await work(unit);
            const denied = (data as { result?: string }).result === 'denied';
            return { status: denied ? 403 : 200, body: { data }, resourceType: 'scan_attempt', resourceId: data.scanAttemptId };
          },
        ),
      ),
    );
    if (result.status === 403) throw assignmentRequired();
    return result.body;
  }

  private async verifyOnce(unit: ScannerUnitOfWork, actor: Actor, body: VerificationBody): Promise<VerificationResponse> {
    const assignments = await this.activeAssignments(unit, actor, 'identity_verify');
    const attempt = (result: VerificationResult, assignment: ScannerAssignment | null, resolution: Resolution | null) =>
      this.recordAttempt(unit, actor, body, 'identity_verify', result, assignment, resolution);

    if (assignments.length === 0) {
      const recorded = await attempt('denied', null, null);
      return this.verificationResponse(recorded, 'denied', body, null);
    }
    const resolution = await this.resolve(unit, body, assignments.map((row) => row.editionId));
    if (resolution.kind !== 'resolved') {
      const recorded = await attempt(resolution.kind, assignments[0]!, resolution);
      return this.verificationResponse(recorded, resolution.kind, body, null);
    }
    const assignment = assignments.find((row) => row.editionId === resolution.editionId)!;
    const eligible = await unit.isEligible(resolution.participantId, resolution.editionId);
    const result: VerificationResult = eligible ? 'valid' : 'ineligible';
    const recorded = await attempt(result, assignment, resolution);
    const participant = eligible ? await unit.findParticipant(resolution.participantId) : null;
    return this.verificationResponse(recorded, result, body, participant);
  }

  private async redeemOnce(
    unit: ScannerUnitOfWork,
    actor: Actor,
    body: RedemptionBody,
    idempotencyKey: string,
  ): Promise<RedemptionResponse> {
    const mealServiceId = body.mealServiceId.toLowerCase();
    const assignment = (await this.activeAssignments(unit, actor, 'food_distribution')).find(
      (row) => row.mealServiceId === mealServiceId,
    );
    const respond = async (
      result: RedemptionResult,
      resolution: Resolution | null,
      extra: Partial<RedemptionResponse> = {},
    ): Promise<RedemptionResponse> => {
      const recorded = await this.recordAttempt(unit, actor, body, 'food_redemption', result, assignment ?? null, resolution);
      return {
        scanAttemptId: recorded.id,
        result,
        serverConfirmed: true,
        entryChannel: body.entryChannel,
        mealServiceId,
        mealPeriod: null,
        redemptionId: null,
        entitlementId: null,
        redeemedAt: null,
        stationName: null,
        redeemedBySameVolunteer: null,
        participant: null,
        checkedAt: recorded.receivedAt.toISOString(),
        ...extra,
      };
    };

    if (!assignment || !assignment.stationId) return respond('denied', null);
    const service = await unit.lockMealService(mealServiceId);
    if (!service) return respond('denied', null);
    if (service.status !== 'open') return respond('service_not_open', null, { mealPeriod: service.mealPeriod });

    const resolution = await this.resolve(unit, body, [service.editionId]);
    if (resolution.kind !== 'resolved') return respond(resolution.kind, resolution, { mealPeriod: service.mealPeriod });
    if (!(await unit.isEligible(resolution.participantId, service.editionId))) {
      return respond('ineligible', resolution, { mealPeriod: service.mealPeriod });
    }
    const entitlementId = await unit.lockActiveEntitlement(service.id, resolution.participantId);
    if (!entitlementId) return respond('not_entitled', resolution, { mealPeriod: service.mealPeriod });

    const participant = await unit.findParticipant(resolution.participantId);
    const prior = await unit.findRedemption(entitlementId);
    if (prior) {
      return respond('already_redeemed', resolution, {
        mealPeriod: service.mealPeriod,
        redemptionId: prior.id,
        entitlementId,
        redeemedAt: prior.redeemedAt.toISOString(),
        stationName: prior.stationName,
        redeemedBySameVolunteer: prior.redeemedByUserId === actor.userId,
        participant,
      });
    }

    const recorded = await this.recordAttempt(unit, actor, body, 'food_redemption', 'redeemed', assignment, resolution);
    const redemption = await unit.insertRedemption({
      entitlementId,
      scanAttemptId: recorded.id,
      redeemedByUserId: actor.userId,
      volunteerAssignmentId: assignment.id,
      stationId: assignment.stationId,
      idempotencyKey,
    });
    return {
      scanAttemptId: recorded.id,
      result: 'redeemed',
      serverConfirmed: true,
      entryChannel: body.entryChannel,
      mealServiceId,
      mealPeriod: service.mealPeriod,
      redemptionId: redemption.id,
      entitlementId,
      redeemedAt: redemption.redeemedAt.toISOString(),
      stationName: null,
      redeemedBySameVolunteer: null,
      participant,
      checkedAt: recorded.receivedAt.toISOString(),
    };
  }

  private async activeAssignments(
    unit: ScannerUnitOfWork,
    actor: Actor,
    type: 'identity_verify' | 'food_distribution',
  ): Promise<ScannerAssignment[]> {
    const volunteerId = await unit.findVolunteerProfileId(actor.userId);
    return volunteerId ? unit.listActiveAssignments(volunteerId, type) : [];
  }

  /** Finds the participant behind a QR code or typed reference within the allowed editions. */
  private async resolve(unit: ScannerUnitOfWork, body: ScanBody, editionIds: string[]): Promise<Resolution> {
    if (body.entryChannel === 'manual') {
      for (const editionId of new Set(editionIds)) {
        const participantId = await unit.resolveManualReference(body.manualReference!, editionId);
        if (participantId) return { kind: 'resolved', participantId, credentialId: null, editionId };
      }
      return { kind: 'invalid', participantId: null, credentialId: null };
    }
    const parsed = this.keyring.parse(body.credentialToken!);
    const credential = parsed ? await unit.findCredential(parsed.credentialId.toLowerCase()) : null;
    if (!parsed || !credential) return { kind: 'invalid', participantId: null, credentialId: null };
    // A forged token names a real credential id, so it must not be linked to that participant.
    if (this.keyring.check(parsed, credential.wrappedKey) === 'invalid') {
      return { kind: 'invalid', participantId: null, credentialId: null };
    }
    const known = { participantId: credential.participantId, credentialId: credential.id };
    if (!editionIds.includes(credential.editionId)) return { kind: 'invalid', ...known };
    // The token never expires, so revocation is what stops a copied or replaced token.
    if (credential.revoked) return { kind: 'revoked', ...known };
    return { kind: 'resolved', ...known, editionId: credential.editionId };
  }

  private recordAttempt(
    unit: ScannerUnitOfWork,
    actor: Actor,
    body: ScanBody,
    purpose: 'identity_verify' | 'food_redemption',
    result: string,
    assignment: ScannerAssignment | null,
    resolution: Resolution | null,
  ): Promise<{ id: string; receivedAt: Date }> {
    return unit.insertScanAttempt({
      clientEventId: body.clientEventId.toLowerCase(),
      volunteerAssignmentId: assignment?.id ?? null,
      scannerUserId: actor.userId,
      credentialId: resolution?.credentialId ?? null,
      participantId: resolution?.participantId ?? null,
      entryChannel: body.entryChannel,
      purpose,
      result,
      presentedTokenDigest: body.credentialToken ? scanDigest(body.credentialToken) : null,
      manualReferenceDigest: body.manualReference ? scanDigest(body.manualReference) : null,
      clientScannedAt: body.clientScannedAt,
      requestFingerprint: requestFingerprint({ purpose, body }),
      failureCode: result === 'denied' ? 'ASSIGNMENT_REQUIRED' : null,
    });
  }

  private verificationResponse(
    recorded: { id: string; receivedAt: Date },
    result: VerificationResult,
    body: VerificationBody,
    participant: ScanParticipant | null,
  ): VerificationResponse {
    return {
      scanAttemptId: recorded.id,
      result,
      purpose: 'identity_verify',
      entryChannel: body.entryChannel,
      participant,
      checkedAt: recorded.receivedAt.toISOString(),
      serverConfirmed: true,
    };
  }
}

function assignmentRequired(): ApiProblem {
  return new ApiProblem(
    403,
    'ASSIGNMENT_REQUIRED',
    'Assignment required',
    'You do not have an active scanner assignment for this task. Ask an organizer.',
  );
}
