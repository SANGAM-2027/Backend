import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actingRoleKey, hasEditionPermission, type Actor } from '../auth/edition-scope.js';
import { digestSecret, randomToken } from '../auth/session-token.js';
import type { Env } from '../config/env.js';
import { ApiProblem, forbidden, unavailable } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import type { CreateInvitationBody } from './invitations.schemas.js';
import { InvitationsRepository } from './invitations.repository.js';

export interface InvitationResponse {
  invitationId: string;
  role: 'organizer' | 'volunteer';
  editionId: string;
  stationId: string | null;
  expiresAt: string;
  status: 'pending';
  invitationToken: string;
}

@Injectable()
export class InvitationsService {
  constructor(
    private readonly repository: InvitationsRepository,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Issues a single-use invitation. Administrators invite organizers (`role.manage`); organizers
   * invite volunteers for their own edition (`volunteer.manage`). Only the token digest is stored;
   * the raw token is returned once to the inviter.
   */
  async create(input: { actor: Actor; body: CreateInvitationBody; requestId: string }): Promise<{ data: InvitationResponse }> {
    const { actor, body } = input;
    const permission = body.role === 'organizer' ? 'role.manage' : 'volunteer.manage';
    const allowed =
      body.role === 'organizer'
        ? actor.permissions.has('role.manage')
        : hasEditionPermission(actor, 'volunteer.manage', body.editionId);
    if (!allowed) throw forbidden();
    if (body.role === 'organizer' && body.stationId) {
      throw domainRule('An organizer invitation cannot name a station.', 'stationId');
    }
    const stationId = body.stationId ?? null;

    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const editionStatus = await unit.findEditionStatus(body.editionId);
        if (!editionStatus) {
          throw new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
        }
        if (editionStatus === 'closed') throw domainRule('A closed edition cannot receive new staff.', 'editionId');
        if (stationId && (await unit.findStationEdition(stationId)) !== body.editionId) {
          throw domainRule('The station does not belong to this edition.', 'stationId');
        }
        const inviterEmail = await unit.findUserEmail(actor.userId);
        if (inviterEmail && inviterEmail.trim().toLowerCase() === body.email) {
          throw domainRule('You cannot invite your own account.', 'email');
        }

        await unit.lockInvitationTarget(body.email, body.role, body.editionId);
        if (await unit.hasPendingInvitation(body.email, body.role, body.editionId)) {
          throw new ApiProblem(
            409,
            'INVITATION_PENDING',
            'Invitation pending',
            'This person already has a pending invitation for this role and edition.',
          );
        }

        const invitationToken = randomToken();
        const ttlMs = this.config.get('INVITATION_TTL_SECONDS', { infer: true }) * 1000;
        const inserted = await unit.insertInvitation({
          emailNormalized: body.email,
          roleKey: body.role,
          editionId: body.editionId,
          stationId,
          tokenDigest: digestSecret(invitationToken),
          createdByUserId: actor.userId,
          expiresAt: new Date(Date.now() + ttlMs),
        });
        if (!inserted) throw unavailable();

        await unit.audit.insert({
          actorUserId: actor.userId,
          actorRoleKey: actingRoleKey(actor, permission),
          action: 'invitation.created',
          resourceType: 'staff_invitation',
          resourceId: inserted.id,
          editionId: body.editionId,
          requestId: input.requestId,
          changeSummary: { roleKey: body.role, stationAssigned: stationId !== null },
        });

        return {
          data: {
            invitationId: inserted.id,
            role: body.role,
            editionId: body.editionId,
            stationId,
            expiresAt: inserted.expiresAt.toISOString(),
            status: 'pending' as const,
            invitationToken,
          },
        };
      }),
    );
  }
}

function domainRule(detail: string, field: string): ApiProblem {
  return new ApiProblem(422, 'DOMAIN_RULE_VIOLATION', 'Invitation not allowed', detail, [
    { field, code: 'DOMAIN_RULE_VIOLATION', message: detail },
  ]);
}
