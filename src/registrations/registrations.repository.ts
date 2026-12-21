import { Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { PgAuditStore, type AuditStore } from '../audit/audit.store.js';
import { DatabaseService, type SqlQuery } from '../database/database.service.js';
import { PgIdempotencyStore, type IdempotencyStore } from '../idempotency/idempotency.store.js';

export interface ActiveEditionRow {
  id: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
}

export interface EditionEventRow {
  id: string;
  key: string;
  status: string;
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
}

export interface KeyedId {
  key: string;
  id: string;
}

/** Team roster members have only a name: the form collects no contact details for them. */
export interface NewParticipant {
  displayName: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  gender: string | null;
}

export interface NewRegistration {
  reference: string;
  editionId: string;
  participantId: string;
  registrationType: string;
  fullName: string;
  email: string;
  phone: string;
  city: string;
  age: number;
  gender: string | null;
  institution: string;
  teamName?: string | null;
  accompanyingName?: string | null;
  payloadVersion: string;
}

export interface NewTeamMember {
  teamId: string;
  participantId: string;
  name: string;
  age: number | null;
  sortOrder: number;
}

export interface NewAccessibilityRecord {
  participantId: string;
  registrationId: string;
  category: string | null;
  categoryOther: string | null;
  assistiveDevices: string | null;
  notes: string | null;
}

export interface RegistrationsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;
  listActiveEditions(): Promise<ActiveEditionRow[]>;
  /** The stored switch for the type in the edition, or null when none is stored. */
  findRegistrationTypeAccess(editionId: string, registrationType: string): Promise<boolean | null>;
  findEventsByKeys(editionId: string, keys: readonly string[]): Promise<EditionEventRow[]>;
  findNeedTypes(keys: readonly string[]): Promise<KeyedId[]>;
  findFoodPreferenceType(key: string): Promise<string | null>;
  /** The newest consent version in effect at `at` for each key. */
  findCurrentConsentTypes(keys: readonly string[], at: Date): Promise<KeyedId[]>;
  insertParticipant(input: NewParticipant): Promise<string>;
  /** Returns null when the reference is already taken. */
  insertRegistration(input: NewRegistration): Promise<string | null>;
  insertPendingEligibility(registrationId: string, participantId: string, teamMemberId?: string | null): Promise<void>;
  insertTeam(input: { registrationId: string; name: string; captainParticipantId: string }): Promise<string>;
  insertTeamMember(input: NewTeamMember): Promise<string>;
  insertSubmittedHistory(registrationId: string, requestId: string): Promise<void>;
  insertEmergencyContact(registrationId: string, contact: { name: string; relation: string; phone: string }): Promise<void>;
  insertFoodPreference(registrationId: string, preferenceTypeId: string, other: string | null): Promise<void>;
  insertConsents(
    registrationId: string,
    participantId: string,
    choices: readonly { consentTypeId: string; choice: string }[],
  ): Promise<void>;
  insertAccessibilityRecord(input: NewAccessibilityRecord): Promise<string>;
  insertNeedSelections(accessibilityRecordId: string, needTypeIds: readonly string[]): Promise<void>;
  insertEventSelections(registrationId: string, participantId: string, eventIds: readonly string[]): Promise<void>;
  findDuplicateCandidate(input: {
    editionId: string;
    email: string;
    registrationType: string;
    excludeRegistrationId: string;
  }): Promise<string | null>;
  insertDuplicateReview(input: {
    editionId: string;
    registrationId: string;
    candidateParticipantId: string;
    reasonCode: string;
  }): Promise<void>;
}

@Injectable()
export abstract class RegistrationsRepository {
  abstract transaction<T>(work: (unit: RegistrationsUnitOfWork) => Promise<T>): Promise<T>;
}

@Injectable()
export class PgRegistrationsRepository extends RegistrationsRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  transaction<T>(work: (unit: RegistrationsUnitOfWork) => Promise<T>): Promise<T> {
    return this.database.transaction((query) => work(new PgRegistrationsUnitOfWork(query)));
  }
}

export class PgRegistrationsUnitOfWork implements RegistrationsUnitOfWork {
  readonly idempotency: IdempotencyStore;
  readonly audit: AuditStore;

  constructor(private readonly query: SqlQuery) {
    this.idempotency = new PgIdempotencyStore(query);
    this.audit = new PgAuditStore(query);
  }

  async listActiveEditions(): Promise<ActiveEditionRow[]> {
    const result = await this.query<ActiveEditionSql>(
      `SELECT id, registration_opens_at, registration_closes_at
       FROM editions
       WHERE status = 'active'
       ORDER BY id
       FOR SHARE`,
      [],
    );
    return result.rows.map((row) => ({
      id: row.id,
      registrationOpensAt: row.registration_opens_at,
      registrationClosesAt: row.registration_closes_at,
    }));
  }

  async findRegistrationTypeAccess(editionId: string, registrationType: string): Promise<boolean | null> {
    const result = await this.query<AccessSql>(
      `SELECT is_open
       FROM registration_type_access
       WHERE edition_id = $1 AND registration_type = $2
       FOR SHARE`,
      [editionId, registrationType],
    );
    return result.rows[0]?.is_open ?? null;
  }

  async findEventsByKeys(editionId: string, keys: readonly string[]): Promise<EditionEventRow[]> {
    const result = await this.query<EventSql>(
      `SELECT id, event_key, status, registration_opens_at, registration_closes_at
       FROM events
       WHERE edition_id = $1 AND event_key = ANY($2::text[])
       ORDER BY event_key`,
      [editionId, [...keys]],
    );
    return result.rows.map((row) => ({
      id: row.id,
      key: row.event_key,
      status: row.status,
      registrationOpensAt: row.registration_opens_at,
      registrationClosesAt: row.registration_closes_at,
    }));
  }

  async findNeedTypes(keys: readonly string[]): Promise<KeyedId[]> {
    const result = await this.query<KeyedSql>(
      `SELECT need_key AS key, id
       FROM accessibility_need_types
       WHERE active AND need_key = ANY($1::text[])`,
      [[...keys]],
    );
    return result.rows.map((row) => ({ key: row.key, id: row.id }));
  }

  async findFoodPreferenceType(key: string): Promise<string | null> {
    const result = await this.query<KeyedSql>(
      'SELECT preference_key AS key, id FROM food_preference_types WHERE active AND preference_key = $1',
      [key],
    );
    return result.rows[0]?.id ?? null;
  }

  async findCurrentConsentTypes(keys: readonly string[], at: Date): Promise<KeyedId[]> {
    const result = await this.query<KeyedSql>(
      `SELECT DISTINCT ON (consent_key) consent_key AS key, id
       FROM consent_types
       WHERE consent_key = ANY($1::text[])
         AND effective_from <= $2
         AND (effective_until IS NULL OR effective_until > $2)
       ORDER BY consent_key, effective_from DESC`,
      [[...keys], at],
    );
    return result.rows.map((row) => ({ key: row.key, id: row.id }));
  }

  async insertParticipant(input: NewParticipant): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO participants (status, display_name, primary_email, primary_phone, city, gender)
       VALUES ('active', $1, $2, $3, $4, $5)
       RETURNING id`,
      [input.displayName, input.email, input.phone, input.city, input.gender],
    );
    return requiredId(result.rows[0]);
  }

  async insertRegistration(input: NewRegistration): Promise<string | null> {
    const result = await this.query<IdSql>(
      `INSERT INTO participant_registrations (
         registration_reference, edition_id, participant_id, registration_type, status, submitted_at,
         applicant_full_name, applicant_email, applicant_phone, city, age_at_registration, gender,
         institution_name_submitted, team_name_submitted, accompanying_name_submitted, submitted_payload_version
       ) VALUES ($1, $2, $3, $4, 'submitted', now(), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (registration_reference) DO NOTHING
       RETURNING id`,
      [
        input.reference,
        input.editionId,
        input.participantId,
        input.registrationType,
        input.fullName,
        input.email,
        input.phone,
        input.city,
        input.age,
        input.gender,
        input.institution,
        input.teamName ?? null,
        input.accompanyingName ?? null,
        input.payloadVersion,
      ],
    );
    return result.rows[0]?.id ?? null;
  }

  async insertPendingEligibility(registrationId: string, participantId: string, teamMemberId: string | null = null): Promise<void> {
    await this.query(
      `INSERT INTO registration_participant_eligibility (registration_id, participant_id, team_member_id, status)
       VALUES ($1, $2, $3, 'pending')`,
      [registrationId, participantId, teamMemberId],
    );
  }

  async insertTeam(input: { registrationId: string; name: string; captainParticipantId: string }): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO teams (registration_id, team_name, captain_participant_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [input.registrationId, input.name, input.captainParticipantId],
    );
    return requiredId(result.rows[0]);
  }

  async insertTeamMember(input: NewTeamMember): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO team_members (team_id, participant_id, member_name_at_submission, age_at_submission, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [input.teamId, input.participantId, input.name, input.age, input.sortOrder],
    );
    return requiredId(result.rows[0]);
  }

  async insertSubmittedHistory(registrationId: string, requestId: string): Promise<void> {
    await this.query(
      `INSERT INTO registration_approval_history (
         registration_id, from_status, to_status, decision, actor_user_id, acted_at, request_id
       ) VALUES ($1, 'draft', 'submitted', 'submitted', NULL, now(), $2)`,
      [registrationId, requestId],
    );
  }

  async insertEmergencyContact(
    registrationId: string,
    contact: { name: string; relation: string; phone: string },
  ): Promise<void> {
    await this.query(
      `INSERT INTO registration_emergency_contacts (registration_id, name, relationship_to_participant, phone)
       VALUES ($1, $2, $3, $4)`,
      [registrationId, contact.name, contact.relation, contact.phone],
    );
  }

  async insertFoodPreference(registrationId: string, preferenceTypeId: string, other: string | null): Promise<void> {
    await this.query(
      `INSERT INTO registration_food_preferences (registration_id, preference_type_id, other_details)
       VALUES ($1, $2, $3)`,
      [registrationId, preferenceTypeId, other],
    );
  }

  async insertConsents(
    registrationId: string,
    participantId: string,
    choices: readonly { consentTypeId: string; choice: string }[],
  ): Promise<void> {
    await this.query(
      `INSERT INTO consent_records (
         registration_id, participant_id, consent_type_id, choice, captured_at, capture_channel
       )
       SELECT $1, $2, picked.consent_type_id, picked.choice, now(), 'website'
       FROM unnest($3::uuid[], $4::text[]) AS picked(consent_type_id, choice)`,
      [registrationId, participantId, choices.map((item) => item.consentTypeId), choices.map((item) => item.choice)],
    );
  }

  async insertAccessibilityRecord(input: NewAccessibilityRecord): Promise<string> {
    const result = await this.query<IdSql>(
      `INSERT INTO accessibility_records (
         participant_id, registration_id, disability_category, disability_category_other,
         assistive_devices, accessibility_notes, recorded_at
       ) VALUES ($1, $2, $3, $4, $5, $6, now())
       RETURNING id`,
      [input.participantId, input.registrationId, input.category, input.categoryOther, input.assistiveDevices, input.notes],
    );
    return requiredId(result.rows[0]);
  }

  async insertNeedSelections(accessibilityRecordId: string, needTypeIds: readonly string[]): Promise<void> {
    if (needTypeIds.length === 0) return;
    await this.query(
      `INSERT INTO accessibility_need_selections (accessibility_record_id, need_type_id)
       SELECT $1, need_type_id FROM unnest($2::uuid[]) AS picked(need_type_id)`,
      [accessibilityRecordId, [...needTypeIds]],
    );
  }

  async insertEventSelections(registrationId: string, participantId: string, eventIds: readonly string[]): Promise<void> {
    if (eventIds.length === 0) return;
    await this.query(
      `INSERT INTO event_registrations (
         event_id, participant_registration_id, participant_id, status, registered_at, status_updated_at
       )
       SELECT picked.event_id, $1, $2, 'selected', now(), now()
       FROM unnest($3::uuid[]) AS picked(event_id)`,
      [registrationId, participantId, [...eventIds]],
    );
  }

  async findDuplicateCandidate(input: {
    editionId: string;
    email: string;
    registrationType: string;
    excludeRegistrationId: string;
  }): Promise<string | null> {
    const result = await this.query<ParticipantIdSql>(
      `SELECT participant_id
       FROM participant_registrations
       WHERE edition_id = $1
         AND registration_type = $3
         AND lower(btrim(applicant_email)) = $2
         AND id <> $4
       ORDER BY submitted_at, id
       LIMIT 1`,
      [input.editionId, input.email, input.registrationType, input.excludeRegistrationId],
    );
    return result.rows[0]?.participant_id ?? null;
  }

  async insertDuplicateReview(input: {
    editionId: string;
    registrationId: string;
    candidateParticipantId: string;
    reasonCode: string;
  }): Promise<void> {
    await this.query(
      `INSERT INTO duplicate_reviews (
         edition_id, registration_id, candidate_participant_id, status, match_reason_code, opened_at
       ) VALUES ($1, $2, $3, 'open', $4, now())`,
      [input.editionId, input.registrationId, input.candidateParticipantId, input.reasonCode],
    );
  }
}

function requiredId(row: IdSql | undefined): string {
  if (!row) throw new Error('Insert did not return an id.');
  return row.id;
}

interface IdSql extends QueryResultRow {
  id: string;
}

interface AccessSql extends QueryResultRow {
  is_open: boolean;
}

interface KeyedSql extends QueryResultRow {
  key: string;
  id: string;
}

interface ParticipantIdSql extends QueryResultRow {
  participant_id: string;
}

interface ActiveEditionSql extends QueryResultRow {
  id: string;
  registration_opens_at: Date | null;
  registration_closes_at: Date | null;
}

interface EventSql extends QueryResultRow {
  id: string;
  event_key: string;
  status: string;
  registration_opens_at: Date | null;
  registration_closes_at: Date | null;
}
