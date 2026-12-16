import { Injectable } from '@nestjs/common';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import { QrKeyring } from './qr-keyring.js';
import type { CurrentQrQuery, OwnSangamIdQuery } from './qr.schemas.js';
import { QrRepository, type DisplayCredentialRow } from './qr.repository.js';

export const QR_SELF_READ = 'qr.self.read';
export const PARTICIPANT_SELF_READ = 'participant.self.read';
const BACKFILL_PERMISSION = 'eligibility.decide';

export interface OwnSangamIdResponse {
  participantId: string;
  sangamId: string | null;
  assignedAt: string | null;
  status: 'assigned' | 'not_assigned';
}

export interface CurrentCredentialResponse {
  credentialId: string;
  status: 'active';
  qrPayload: string;
  issuedAt: string;
  displayName: string;
  sangamId: string | null;
  registrationReference: string | null;
  events: string[];
}


export interface BackfillResponse {
  editionId: string;
  issued: { participantId: string; credentialId: string }[];
  issuedCount: number;
}

@Injectable()
export class QrService {
  constructor(
    private readonly repository: QrRepository,
    private readonly keyring: QrKeyring,
  ) {}

  /**
   * Returns the static signed token of one of the caller's linked participants. The token is
   * recomputed from the wrapped key on each call and never stored.
   */
  async currentCredential(input: { actor: Actor; query: CurrentQrQuery }): Promise<{ data: CurrentCredentialResponse }> {
    if (!input.actor.permissions.has(QR_SELF_READ)) throw forbidden();
    const { credential, pass } = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const linked = await unit.linkedParticipantIds(input.actor.userId);
        const participantId = selectParticipant(linked, input.query.participantId);
        const credentials = (await unit.listActiveCredentials(participantId)).filter(
          (row) => input.query.editionId === undefined || row.editionId === input.query.editionId,
        );
        const selected = selectCredential(credentials);
        const pass = await unit.findParticipantPass(participantId, selected.editionId);
        return { credential: selected, pass };
      }),
    );
    return {
      data: {
        credentialId: credential.id,
        status: 'active',
        qrPayload: this.keyring.token(credential.id, credential.wrappedKey),
        issuedAt: credential.issuedAt.toISOString(),
        displayName: pass.displayName,
        sangamId: pass.sangamId,
        registrationReference: pass.registrationReference,
        events: pass.events,
      },
    };
  }


  /** Returns the Sangam ID of one of the caller's linked participants, or null before eligibility. */
  async ownSangamId(input: { actor: Actor; query: OwnSangamIdQuery }): Promise<{ data: OwnSangamIdResponse }> {
    if (!input.actor.permissions.has(PARTICIPANT_SELF_READ)) throw forbidden();
    const { participantId, row } = await inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const linked = await unit.linkedParticipantIds(input.actor.userId);
        if (input.query.participantId === undefined && linked.length > 1) {
          throw new ApiProblem(
            409,
            'MULTIPLE_PARTICIPANT_LINKS',
            'Selection required',
            'Choose which participant profile to show.',
            [{ field: 'participantId', code: 'REQUIRED', message: 'Send this value to choose a profile.' }],
          );
        }
        const participantId = selectParticipant(linked, input.query.participantId);
        return { participantId, row: await unit.findSangamId(participantId) };
      }),
    );
    if (!row) throw participantLinkRequired();
    return {
      data: {
        participantId,
        sangamId: row.sangamId,
        assignedAt: row.assignedAt ? row.assignedAt.toISOString() : null,
        status: row.sangamId ? 'assigned' : 'not_assigned',
      },
    };
  }

  /** Issues the missing credential for every participant already eligible in the edition. */
  async backfill(input: {
    actor: Actor;
    editionId: string;
    idempotencyKey: string;
    requestId: string;
  }): Promise<{ data: BackfillResponse }> {
    if (!hasEditionPermission(input.actor, BACKFILL_PERMISSION, input.editionId)) throw forbidden();
    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: 'qr.backfill', actorUserId: input.actor.userId, key: input.idempotencyKey },
          requestFingerprint({ editionId: input.editionId }),
          async () => {
            if (!(await unit.editionExists(input.editionId))) {
              throw new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
            }
            const issued: BackfillResponse['issued'] = [];
            for (const participantId of await unit.lockEligibleWithoutCredential(input.editionId)) {
              const credential = await unit.qrCredentials.insert({
                participantId,
                editionId: input.editionId,
                wrappedKey: this.keyring.newWrappedKey(),
              });
              if (credential) issued.push({ participantId, credentialId: credential.id });
            }
            await unit.audit.insert({
              actorUserId: input.actor.userId,
              actorRoleKey: actingRoleKey(input.actor, BACKFILL_PERMISSION),
              action: 'qr.credentials_backfilled',
              resourceType: 'edition',
              resourceId: input.editionId,
              editionId: input.editionId,
              requestId: input.requestId,
              changeSummary: { issuedCount: issued.length },
            });
            return {
              status: 200,
              body: { data: { editionId: input.editionId, issued, issuedCount: issued.length } },
              resourceType: 'edition',
              resourceId: input.editionId,
            };
          },
        ),
      ),
    );
    return result.body;
  }
}

function selectParticipant(linked: string[], requested: string | undefined): string {
  if (requested !== undefined) {
    if (!linked.includes(requested.toLowerCase())) throw participantLinkRequired();
    return requested.toLowerCase();
  }
  if (linked.length === 0) throw participantLinkRequired();
  if (linked.length > 1) throw selectionRequired('participantId');
  return linked[0]!;
}

function selectCredential(credentials: DisplayCredentialRow[]): DisplayCredentialRow {
  const usable = credentials.filter((row) => row.eligible);
  if (usable.length === 0) {
    throw new ApiProblem(
      403,
      'NOT_ELIGIBLE',
      'QR not available',
      'Your QR code will be available after an administrator marks you eligible.',
    );
  }
  if (usable.length > 1) throw selectionRequired('editionId');
  return usable[0]!;
}

function participantLinkRequired(): ApiProblem {
  return new ApiProblem(
    403,
    'PARTICIPANT_LINK_REQUIRED',
    'Participant link required',
    'Sign in with the Google account that matches your registration email.',
  );
}

function selectionRequired(field: 'participantId' | 'editionId'): ApiProblem {
  return new ApiProblem(
    409,
    'PARTICIPANT_SELECTION_REQUIRED',
    'Selection required',
    'Choose which participant profile and edition to show.',
    [{ field, code: 'REQUIRED', message: 'Send this value to choose a profile or edition.' }],
  );
}
