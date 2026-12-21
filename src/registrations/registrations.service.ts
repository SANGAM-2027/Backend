import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { ApiProblem } from '../http/api-problem.js';
import { inTransaction } from '../http/persistence-errors.js';
import { requestFingerprint } from '../idempotency/fingerprint.js';
import { runIdempotent } from '../idempotency/idempotent.js';
import { generateRegistrationReference } from './identifiers.js';
import { isRegistrationTypeOpen, isWindowOpen } from './registration-types.js';
import type { WebsiteRegistration } from './registrations.schemas.js';
import { RegistrationsRepository, type RegistrationsUnitOfWork } from './registrations.repository.js';

export const WEBSITE_PAYLOAD_VERSION = 'website-v1';

const CONSENT_FIELDS = [
  { key: 'accuracy', field: 'informationAccurate', given: 'acknowledged' },
  { key: 'medical_fitness', field: 'medicalFitness', given: 'acknowledged' },
  { key: 'data_processing', field: 'dataProcessing', given: 'granted' },
  { key: 'media', field: 'mediaConsent', given: 'granted' },
] as const;

export interface WebsiteRegistrationResult {
  status: number;
  body: { ok: true; id: string };
}

@Injectable()
export class RegistrationsService {
  private readonly logger = new Logger(RegistrationsService.name);

  constructor(
    private readonly repository: RegistrationsRepository,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Persists a website registration as a guest submission. The participant starts with a
   * pending eligibility decision, no Sangam ID, and no meal entitlement.
   */
  async submitWebsite(input: {
    payload: WebsiteRegistration;
    idempotencyKey: string | null;
    requestId: string;
  }): Promise<WebsiteRegistrationResult> {
    if (!this.config.get('PUBLIC_REGISTRATION_ENABLED', { infer: true })) throw registrationUnavailable();
    const fingerprint = requestFingerprint(input.payload);
    const result = await inTransaction(() =>
      this.repository.transaction((unit) =>
        runIdempotent(
          unit.idempotency,
          { scope: 'registration.website', actorUserId: null, key: input.idempotencyKey },
          fingerprint,
          async () => {
            const registration = await this.persist(unit, input.payload, input.requestId);
            return {
              status: 201,
              body: { ok: true as const, id: registration.reference },
              resourceType: 'participant_registration',
              resourceId: registration.id,
            };
          },
        ),
      ),
    );
    return { status: result.replayed ? 200 : result.status, body: result.body };
  }

  private async persist(
    unit: RegistrationsUnitOfWork,
    payload: WebsiteRegistration,
    requestId: string,
  ): Promise<{ id: string; reference: string }> {
    const now = new Date();
    const editionId = await this.openEdition(unit, now);
    const type = payload.registrationType;
    if (!isRegistrationTypeOpen(type, await unit.findRegistrationTypeAccess(editionId, type))) {
      throw new ApiProblem(
        422,
        'REGISTRATION_TYPE_CLOSED',
        'Registration type closed',
        'Registration for this type is not open right now. Choose another type, or check back later.',
        [{ field: 'registrationType', code: 'REGISTRATION_TYPE_CLOSED', message: 'This registration type is closed.' }],
      );
    }
    const eventIds = await this.resolveEvents(unit, editionId, payload.events, now);

    const needs = payload.accessibility?.needs ?? [];
    const accessibilityNotes = payload.accessibility?.notes ?? null;
    const needTypes = await unit.findNeedTypes(needs);
    const foodTypeId = payload.food ? await unit.findFoodPreferenceType(payload.food.preference) : null;
    const consentTypes = await unit.findCurrentConsentTypes(
      CONSENT_FIELDS.map((item) => item.key),
      now,
    );
    if (
      needTypes.length !== needs.length ||
      (payload.food && !foodTypeId) ||
      consentTypes.length !== CONSENT_FIELDS.length
    ) {
      this.logger.error('Registration lookup catalogs are not seeded.');
      throw registrationUnavailable();
    }

    const email = payload.personal.email.toLowerCase();
    const participantId = await unit.insertParticipant({
      displayName: payload.personal.fullName,
      email,
      phone: payload.personal.phone,
      city: payload.personal.city,
      gender: payload.personal.gender ?? null,
    });

    let registrationId: string | null = null;
    let reference = '';
    for (let attempt = 0; attempt < 5 && !registrationId; attempt += 1) {
      reference = generateRegistrationReference();
      registrationId = await unit.insertRegistration({
        reference,
        editionId,
        participantId,
        registrationType: payload.registrationType,
        fullName: payload.personal.fullName,
        email,
        phone: payload.personal.phone,
        city: payload.personal.city,
        age: payload.personal.age,
        gender: payload.personal.gender ?? null,
        institution: payload.personal.institution,
        teamName: payload.team?.name ?? null,
        accompanyingName: payload.accompanying ?? null,
        payloadVersion: WEBSITE_PAYLOAD_VERSION,
      });
    }
    if (!registrationId) {
      this.logger.error('Could not allocate a unique registration reference.');
      throw registrationUnavailable();
    }

    await unit.insertPendingEligibility(registrationId, participantId);
    const memberParticipantIds = payload.team
      ? await this.persistTeam(unit, registrationId, participantId, payload.team)
      : [];
    await unit.insertSubmittedHistory(registrationId, requestId);
    await unit.insertEmergencyContact(registrationId, payload.emergencyContact);
    if (payload.food && foodTypeId) {
      await unit.insertFoodPreference(registrationId, foodTypeId, payload.food.other ?? null);
    }
    await unit.insertConsents(
      registrationId,
      participantId,
      CONSENT_FIELDS.map((item) => ({
        consentTypeId: consentTypes.find((type) => type.key === item.key)?.id ?? '',
        choice: payload.consent[item.field] ? item.given : 'declined',
      })),
    );

    if (payload.disability || needs.length > 0 || accessibilityNotes) {
      // The UDID is validated but not stored: its column requires encryption at rest, and no key exists yet.
      const recordId = await unit.insertAccessibilityRecord({
        participantId,
        registrationId,
        category: payload.disability?.category ?? null,
        categoryOther: payload.disability?.categoryOther ?? null,
        assistiveDevices: payload.disability?.assistiveDevices ?? null,
        notes: accessibilityNotes,
      });
      await unit.insertNeedSelections(
        recordId,
        needTypes.map((type) => type.id),
      );
    }
    for (const id of [participantId, ...memberParticipantIds]) {
      await unit.insertEventSelections(registrationId, id, eventIds);
    }

    const candidate = await unit.findDuplicateCandidate({
      editionId,
      email,
      registrationType: payload.registrationType,
      excludeRegistrationId: registrationId,
    });
    if (candidate) {
      await unit.insertDuplicateReview({
        editionId,
        registrationId,
        candidateParticipantId: candidate,
        reasonCode: 'email_edition_type',
      });
    }

    await unit.audit.insert({
      actorUserId: null,
      actorRoleKey: null,
      action: 'registration.submitted',
      resourceType: 'participant_registration',
      resourceId: registrationId,
      editionId,
      requestId,
      changeSummary: {
        registrationType: payload.registrationType,
        eventCount: eventIds.length,
        teamMemberCount: memberParticipantIds.length,
        duplicateReviewOpened: candidate !== null,
      },
    });
    return { id: registrationId, reference };
  }

  /**
   * Each roster member gets their own participant profile and pending eligibility, linked to the
   * captain's registration. Member disability categories are not stored until that is approved.
   */
  private async persistTeam(
    unit: RegistrationsUnitOfWork,
    registrationId: string,
    captainParticipantId: string,
    team: NonNullable<WebsiteRegistration['team']>,
  ): Promise<string[]> {
    const teamId = await unit.insertTeam({ registrationId, name: team.name, captainParticipantId });
    const ids: string[] = [];
    for (const [index, member] of team.members.entries()) {
      const memberParticipantId = await unit.insertParticipant({
        displayName: member.name,
        email: null,
        phone: null,
        city: null,
        gender: null,
      });
      const teamMemberId = await unit.insertTeamMember({
        teamId,
        participantId: memberParticipantId,
        name: member.name,
        age: member.age,
        sortOrder: index,
      });
      await unit.insertPendingEligibility(registrationId, memberParticipantId, teamMemberId);
      ids.push(memberParticipantId);
    }
    return ids;
  }

  private async openEdition(unit: RegistrationsUnitOfWork, now: Date): Promise<string> {
    const open = (await unit.listActiveEditions()).filter((edition) => isWindowOpen(edition, now));
    if (open.length === 0) {
      throw new ApiProblem(422, 'REGISTRATION_CLOSED', 'Registration closed', 'Registration is closed.');
    }
    if (open.length > 1) {
      this.logger.error('More than one edition has registration open.');
      throw registrationUnavailable();
    }
    return open[0]!.id;
  }

  private async resolveEvents(
    unit: RegistrationsUnitOfWork,
    editionId: string,
    keys: readonly string[],
    now: Date,
  ): Promise<string[]> {
    if (keys.length === 0) return [];
    const events = await unit.findEventsByKeys(editionId, keys);
    const available = events.filter(
      (event) =>
        event.status === 'published' &&
        (event.registrationOpensAt === null || event.registrationOpensAt <= now) &&
        (event.registrationClosesAt === null || now < event.registrationClosesAt),
    );
    if (available.length !== keys.length) {
      throw new ApiProblem(
        422,
        'EVENT_NOT_AVAILABLE',
        'Event not available',
        'One or more selected events are not open for registration.',
      );
    }
    return keys.map((key) => available.find((event) => event.key === key)!.id);
  }
}

function registrationUnavailable(): ApiProblem {
  return new ApiProblem(
    503,
    'SERVICE_UNAVAILABLE',
    'Service unavailable',
    'Registration is temporarily unavailable.',
    [],
    true,
  );
}
