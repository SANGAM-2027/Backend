import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { actingRoleKey, type Actor } from '../auth/edition-scope.js';
import type { Env } from '../config/env.js';
import { ApiProblem, forbidden } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import type { AccessEditionRow, RegistrationTypeAccessRow } from './registration-access.repository.js';
import { RegistrationAccessRepository } from './registration-access.repository.js';
import type { UpdateRegistrationAccessBody } from './registration-access.schemas.js';
import { REGISTRATION_TYPES, isRegistrationTypeOpen, isWindowOpen, type RegistrationType } from './registration-types.js';

export const REGISTRATION_ACCESS_PERMISSION = 'system.manage';

/**
 * `open`: one edition is inside its registration window. `closed`: none is. `unavailable`: public
 * registration is switched off on the server, or more than one edition is open (submissions fail).
 */
export type PublicRegistrationState = 'open' | 'closed' | 'unavailable';

export interface PublicRegistrationAccess {
  state: PublicRegistrationState;
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
  /** `open` is true only when a submission of that type would be accepted now. */
  types: { registrationType: RegistrationType; open: boolean }[];
}

export interface AdminRegistrationTypeAccess {
  registrationType: RegistrationType;
  isOpen: boolean;
  /** True when no switch is stored and the default applies. */
  isDefault: boolean;
  updatedAt: string | null;
  updatedByUserId: string | null;
}

export interface AdminRegistrationAccess {
  editionId: string;
  editionName: string;
  editionStatus: string;
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
  /** The edition is active and inside its registration window. */
  windowOpen: boolean;
  /** PUBLIC_REGISTRATION_ENABLED on the server. When false, no type accepts submissions. */
  publicRegistrationEnabled: boolean;
  types: AdminRegistrationTypeAccess[];
}

@Injectable()
export class RegistrationAccessService {
  constructor(
    private readonly repository: RegistrationAccessRepository,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Public: which registration types the website can submit right now. Uses the same rules as POST /registrations. */
  async publicStatus(): Promise<{ data: PublicRegistrationAccess }> {
    const editions = await inTransaction(() => this.repository.listActiveEditions());
    const now = new Date();
    const open = editions.filter((edition) => isWindowOpen(edition, now));
    const enabled = this.publicRegistrationEnabled();
    const state: PublicRegistrationState = !enabled || open.length > 1 ? 'unavailable' : open.length === 1 ? 'open' : 'closed';
    const shown = open.length === 1 ? open[0] : editions.length === 1 ? editions[0] : undefined;
    return {
      data: {
        state,
        registrationOpensAt: shown?.registrationOpensAt?.toISOString() ?? null,
        registrationClosesAt: shown?.registrationClosesAt?.toISOString() ?? null,
        types: REGISTRATION_TYPES.map((registrationType) => ({
          registrationType,
          open: state === 'open' && isRegistrationTypeOpen(registrationType, storedSwitch(open[0]!.access, registrationType)),
        })),
      },
    };
  }

  async read(input: { actor: Actor; editionId: string }): Promise<{ data: AdminRegistrationAccess }> {
    authorize(input.actor);
    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const edition = await unit.findEdition(input.editionId);
        if (!edition) throw editionNotFound();
        return { data: this.toAdmin(edition, await unit.listAccess(edition.id)) };
      }),
    );
  }

  async update(input: {
    actor: Actor;
    editionId: string;
    body: UpdateRegistrationAccessBody;
    requestId: string;
  }): Promise<{ data: AdminRegistrationAccess }> {
    const { actor, body } = input;
    authorize(actor);
    const settings = REGISTRATION_TYPES.flatMap((registrationType) => {
      const isOpen = body.all ?? body.types?.[registrationType];
      return isOpen === undefined ? [] : [{ registrationType, isOpen }];
    });

    return inTransaction(() =>
      this.repository.transaction(async (unit) => {
        const edition = await unit.findEdition(input.editionId);
        if (!edition) throw editionNotFound();
        await unit.saveAccess(edition.id, settings, actor.userId);
        await unit.audit.insert({
          actorUserId: actor.userId,
          actorRoleKey: actingRoleKey(actor, REGISTRATION_ACCESS_PERMISSION),
          action: 'registration_access.updated',
          resourceType: 'edition',
          resourceId: edition.id,
          editionId: edition.id,
          requestId: input.requestId,
          changeSummary: {
            scope: body.all === undefined ? 'types' : 'all',
            opened: settings.filter((item) => item.isOpen).map((item) => item.registrationType),
            closed: settings.filter((item) => !item.isOpen).map((item) => item.registrationType),
          },
        });
        return { data: this.toAdmin(edition, await unit.listAccess(edition.id)) };
      }),
    );
  }

  private publicRegistrationEnabled(): boolean {
    return this.config.get('PUBLIC_REGISTRATION_ENABLED', { infer: true }) === true;
  }

  private toAdmin(edition: AccessEditionRow, access: readonly RegistrationTypeAccessRow[]): AdminRegistrationAccess {
    return {
      editionId: edition.id,
      editionName: edition.displayName,
      editionStatus: edition.status,
      registrationOpensAt: edition.registrationOpensAt?.toISOString() ?? null,
      registrationClosesAt: edition.registrationClosesAt?.toISOString() ?? null,
      windowOpen: edition.status === 'active' && isWindowOpen(edition, new Date()),
      publicRegistrationEnabled: this.publicRegistrationEnabled(),
      types: REGISTRATION_TYPES.map((registrationType) => {
        const row = access.find((item) => item.registrationType === registrationType);
        return {
          registrationType,
          isOpen: isRegistrationTypeOpen(registrationType, row?.isOpen),
          isDefault: row === undefined,
          updatedAt: row?.updatedAt.toISOString() ?? null,
          updatedByUserId: row?.updatedByUserId ?? null,
        };
      }),
    };
  }
}

function storedSwitch(access: readonly RegistrationTypeAccessRow[], type: RegistrationType): boolean | null {
  return access.find((item) => item.registrationType === type)?.isOpen ?? null;
}

function authorize(actor: Actor): void {
  if (!actor.permissions.has(REGISTRATION_ACCESS_PERMISSION)) throw forbidden();
}

function editionNotFound(): ApiProblem {
  return new ApiProblem(404, 'EDITION_NOT_FOUND', 'Edition not found', 'This edition was not found.');
}
