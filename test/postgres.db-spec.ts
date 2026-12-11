import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAuditStore } from '../src/audit/audit.store.js';
import { PgAuthUnitOfWork } from '../src/auth/auth.repository.js';
import type { Actor } from '../src/auth/edition-scope.js';
import { permissionsFor, type RoleKey } from '../src/auth/role-catalog.js';
import { createScheduleBodySchema, createVenueBodySchema, recordResultBodySchema } from '../src/competition/competition.schemas.js';
import { CompetitionRepository, PgCompetitionUnitOfWork, type CompetitionUnitOfWork } from '../src/competition/competition.repository.js';
import { CompetitionService } from '../src/competition/competition.service.js';
import { problemFromZod } from '../src/http/api-problem.js';
import { rankStandings } from '../src/competition/standings.js';
import { digestSecret, randomToken } from '../src/auth/session-token.js';
import type { SqlQuery } from '../src/database/database.service.js';
import { applyEnvLines } from '../src/database/migrate.js';
import { splitSqlStatements } from '../src/database/sql-script.js';
import { PgEditionsUnitOfWork } from '../src/editions/editions.repository.js';
import { EVENT_CATALOG } from '../src/editions/event-catalog.js';
import { PgEligibilityUnitOfWork } from '../src/eligibility/eligibility.repository.js';
import { PgIdempotencyStore } from '../src/idempotency/idempotency.store.js';
import { PgInvitationsUnitOfWork } from '../src/invitations/invitations.repository.js';
import { PgMealsUnitOfWork } from '../src/meals/meals.repository.js';
import { scanDigest } from '../src/qr/qr-codes.js';
import { QrKeyring } from '../src/qr/qr-keyring.js';
import { PgQrUnitOfWork } from '../src/qr/qr.repository.js';
import { formatSangamId, generateRegistrationReference, SANGAM_ID_PATTERN } from '../src/registrations/identifiers.js';
import { PgRegistrationsUnitOfWork } from '../src/registrations/registrations.repository.js';
import { PgScannerUnitOfWork } from '../src/scanner/scanner.repository.js';
import { PgVolunteersUnitOfWork } from '../src/volunteers/volunteers.repository.js';

/**
 * Runs the Phase 4A repositories against the PostgreSQL in Backend/.env. Everything, including
 * pending migration 0004 when it is not applied yet, runs in transactions that are rolled back,
 * so the database is left exactly as it was.
 */
const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) applyEnvLines(readFileSync(envFile, 'utf8'), process.env);
const DATABASE_URL = process.env.DATABASE_URL;

const MIGRATION_0004 = '0004_admin_eligibility_sequential_ids.sql';
const MIGRATION_0005 = '0005_schedules_fixtures_leaderboards.sql';
const PHASE_TABLES = [
  'users',
  'editions',
  'events',
  'participants',
  'participant_registrations',
  'registration_participant_eligibility',
  'consent_records',
  'event_registrations',
  'duplicate_reviews',
  'staff_invitations',
  'idempotency_records',
  'audit_logs',
  'food_entitlements',
  'participant_qr_credentials',
  'participant_account_links',
  'meal_services',
  'service_stations',
  'volunteer_profiles',
  'volunteer_assignments',
  'scan_attempts',
  'food_redemptions',
];

function connect(): pg.Client {
  return new pg.Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 15_000, application_name: 'sangam-db-spec' });
}

function queryOf(client: pg.Client): SqlQuery {
  return ((text: string, params: readonly unknown[]) => client.query(text, [...params])) as SqlQuery;
}

async function rowCounts(client: pg.Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of PHASE_TABLES) {
    const result = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    counts[table] = result.rows[0]!.n;
  }
  for (const table of ['venues', 'event_schedules', 'fixtures', 'event_standings']) {
    const present = await client.query<{ t: string | null }>('SELECT to_regclass($1) AS t', [`public.${table}`]);
    if (present.rows[0]?.t) {
      counts[table] = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;
    }
  }
  const counter = await client.query<{ t: string | null }>("SELECT to_regclass('public.sangam_id_counters') AS t");
  if (counter.rows[0]!.t) {
    counts.sangam_id_counters = (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM sangam_id_counters')).rows[0]!.n;
  }
  return counts;
}

/** Applies 0005 inside the open transaction unless the database already has it. */
async function ensureMigration0005(client: pg.Client): Promise<boolean> {
  const applied = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [MIGRATION_0005]);
  if ((applied.rowCount ?? 0) > 0) return false;
  const sql = readFileSync(new URL(`../migrations/${MIGRATION_0005}`, import.meta.url), 'utf8');
  for (const statement of splitSqlStatements(sql)) await client.query(statement);
  return true;
}

function staffActor(userId: string, key: RoleKey, editionId: string | null): Actor {
  return { userId, roles: [{ key, editionId }], permissions: new Set(permissionsFor(key)) };
}

/** Applies 0004 inside the open transaction unless the database already has it. */
async function ensureMigration0004(client: pg.Client): Promise<boolean> {
  const applied = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [MIGRATION_0004]);
  if ((applied.rowCount ?? 0) > 0) return false;
  const sql = readFileSync(new URL(`../migrations/${MIGRATION_0004}`, import.meta.url), 'utf8');
  for (const statement of splitSqlStatements(sql)) await client.query(statement);
  return true;
}

describe.skipIf(!DATABASE_URL)('Phase 4A repositories on PostgreSQL', () => {
  const client = connect();
  let before: Record<string, number>;
  let migration0004Pending = false;

  beforeAll(async () => {
    await client.connect();
    before = await rowCounts(client);
    const applied = await client.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [MIGRATION_0004]);
    migration0004Pending = (applied.rowCount ?? 0) === 0;
  });

  afterAll(async () => {
    try {
      expect(await rowCounts(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  it('runs the full edition, registration, invitation, and eligibility flow, then rolls it back', async () => {
    const query = queryOf(client);
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      await ensureMigration0004(client);
      const suffix = randomUUID().slice(0, 8);

      const auth = new PgAuthUnitOfWork(query);
      const adminId = await auth.insertUser(`db-spec-admin-${suffix}@example.org`);

      const editions = new PgEditionsUnitOfWork(query);
      const edition = await editions.insertEdition({
        editionKey: `db-spec-${suffix}`,
        displayName: 'DB spec edition',
        timeZone: 'Asia/Kolkata',
        startsAt: new Date('2026-12-20T03:30:00Z'),
        endsAt: new Date('2026-12-21T12:30:00Z'),
      });
      expect(edition).toMatchObject({ status: 'draft', version: 1, timeZone: 'Asia/Kolkata' });
      expect(
        await editions.insertEdition({ editionKey: `db-spec-${suffix}`, displayName: 'x', timeZone: 'UTC', startsAt: null, endsAt: null }),
      ).toBeNull();
      expect(await editions.attachEvents(edition!.id, EVENT_CATALOG, adminId)).toBe(EVENT_CATALOG.length);
      const events = await editions.listEvents(edition!.id);
      expect(events.map((event) => event.key).sort()).toEqual(EVENT_CATALOG.map((event) => event.key).sort());
      expect(events.find((event) => event.key === 'blind-cricket')?.sportKey).toBe('cricket');

      const athletics = events.find((event) => event.key === 'athletics')!;
      const lockedEvent = await editions.lockEvent(athletics.id);
      expect(lockedEvent).toMatchObject({ status: 'draft', editionStatus: 'draft' });
      expect((await editions.updateEventStatus(athletics.id, 'published')).status).toBe('published');

      const now = Date.now();
      const locked = await editions.lockEdition(edition!.id);
      const opened = await editions.updateEdition(edition!.id, locked!.version, {
        status: 'active',
        registrationOpensAt: new Date(now - 86_400_000),
        registrationClosesAt: new Date(now + 86_400_000),
        startsAt: locked!.startsAt,
        endsAt: locked!.endsAt,
      });
      expect(opened).toMatchObject({ status: 'active', version: 2 });
      expect(await editions.updateEdition(edition!.id, 1, { ...opened!, status: 'active' })).toBeNull();
      expect((await editions.findEdition(edition!.id))?.version).toBe(2);

      const idempotency = new PgIdempotencyStore(query);
      const scope = { scope: 'db.spec', actorUserId: null, key: randomUUID() };
      await idempotency.lock(scope);
      expect(await idempotency.find(scope)).toBeNull();
      await idempotency.save({
        ...scope,
        fingerprint: Buffer.alloc(32, 1),
        status: 201,
        body: { ok: true },
        resourceType: 'edition',
        resourceId: edition!.id,
        expiresAt: new Date(now + 60_000),
      });
      expect(await idempotency.find(scope)).toMatchObject({ status: 201, body: { ok: true } });
      await new PgAuditStore(query).insert({
        actorUserId: adminId,
        actorRoleKey: 'system_administrator',
        action: 'db.spec',
        resourceType: 'edition',
        resourceId: edition!.id,
        editionId: edition!.id,
        requestId: 'req_dbspec01',
        changeSummary: { ok: true },
      });

      const registrations = new PgRegistrationsUnitOfWork(query);
      expect((await registrations.listActiveEditions()).map((row) => row.id)).toContain(edition!.id);
      expect((await registrations.findEventsByKeys(edition!.id, ['athletics', 'chess'])).map((row) => row.status).sort()).toEqual([
        'draft',
        'published',
      ]);
      const needs = await registrations.findNeedTypes(['screen-reader-material']);
      const foodTypeId = await registrations.findFoodPreferenceType('veg');
      const consentTypes = await registrations.findCurrentConsentTypes(['accuracy', 'medical_fitness', 'data_processing', 'media'], new Date());
      expect(needs).toHaveLength(1);
      expect(foodTypeId).not.toBeNull();
      expect(consentTypes).toHaveLength(4);

      const people: { registrationId: string; participantId: string }[] = [];
      for (let index = 0; index < 3; index += 1) {
        const email = `db-spec-athlete-${suffix}@example.org`;
        const participantId = await registrations.insertParticipant({ displayName: `Athlete ${index}`, email, phone: '9876543210', city: 'Pune', gender: null });
        const reference = generateRegistrationReference();
        const registration = {
          reference,
          editionId: edition!.id,
          participantId,
          registrationType: 'individual',
          fullName: `Athlete ${index}`,
          email,
          phone: '9876543210',
          city: 'Pune',
          age: 19,
          gender: null,
          institution: 'School',
          payloadVersion: 'website-v1',
        };
        const registrationId = await registrations.insertRegistration(registration);
        expect(registrationId).not.toBeNull();
        expect(await registrations.insertRegistration({ ...registration, participantId })).toBeNull();
        await registrations.insertPendingEligibility(registrationId!, participantId);
        await registrations.insertSubmittedHistory(registrationId!, 'req_dbspec01');
        await registrations.insertEmergencyContact(registrationId!, { name: 'Parent', relation: 'Parent', phone: '9876543210' });
        await registrations.insertFoodPreference(registrationId!, foodTypeId!, null);
        await registrations.insertConsents(
          registrationId!,
          participantId,
          consentTypes.map((type) => ({ consentTypeId: type.id, choice: type.key === 'media' ? 'declined' : 'granted' })),
        );
        const recordId = await registrations.insertAccessibilityRecord({
          participantId,
          registrationId: registrationId!,
          category: 'visual',
          categoryOther: null,
          assistiveDevices: null,
          notes: null,
        });
        await registrations.insertNeedSelections(recordId, needs.map((need) => need.id));
        await registrations.insertEventSelections(registrationId!, participantId, [athletics.id]);
        const candidate = await registrations.findDuplicateCandidate({
          editionId: edition!.id,
          email,
          registrationType: 'individual',
          excludeRegistrationId: registrationId!,
        });
        if (index === 0) expect(candidate).toBeNull();
        else {
          expect(candidate).toBe(people[0]!.participantId);
          await registrations.insertDuplicateReview({ editionId: edition!.id, registrationId: registrationId!, candidateParticipantId: candidate!, reasonCode: 'email_edition_type' });
        }
        people.push({ registrationId: registrationId!, participantId });
      }
      const entitlements = await client.query('SELECT count(*)::int AS n FROM food_entitlements WHERE participant_id = ANY($1::uuid[])', [
        people.map((person) => person.participantId),
      ]);
      expect(entitlements.rows[0].n).toBe(0);

      const invitations = new PgInvitationsUnitOfWork(query);
      expect(await invitations.findEditionStatus(edition!.id)).toBe('active');
      expect(await invitations.findUserEmail(adminId)).toBe(`db-spec-admin-${suffix}@example.org`);
      await invitations.lockInvitationTarget(`lead-${suffix}@example.org`, 'organizer', edition!.id);
      expect(await invitations.hasPendingInvitation(`lead-${suffix}@example.org`, 'organizer', edition!.id)).toBe(false);
      const invitation = await invitations.insertInvitation({
        emailNormalized: `lead-${suffix}@example.org`,
        roleKey: 'organizer',
        editionId: edition!.id,
        stationId: null,
        tokenDigest: digestSecret(randomToken()),
        createdByUserId: adminId,
        expiresAt: new Date(now + 3_600_000),
      });
      expect(invitation?.id).toEqual(expect.any(String));
      expect(await invitations.hasPendingInvitation(`lead-${suffix}@example.org`, 'organizer', edition!.id)).toBe(true);
      expect(
        await invitations.insertInvitation({
          emailNormalized: `x-${suffix}@example.org`,
          roleKey: 'nobody',
          editionId: edition!.id,
          stationId: null,
          tokenDigest: digestSecret(randomToken()),
          createdByUserId: adminId,
          expiresAt: new Date(now + 3_600_000),
        }),
      ).toBeNull();
      const meal = await client.query<{ id: string }>(
        `INSERT INTO meal_services (edition_id, service_key, meal_period, service_date, status)
         VALUES ($1, 'db-spec-lunch', 'lunch', '2026-12-20', 'draft') RETURNING id`,
        [edition!.id],
      );
      const station = await client.query<{ id: string }>(
        `INSERT INTO service_stations (meal_service_id, station_code, display_name, status)
         VALUES ($1, 'A', 'Counter A', 'active') RETURNING id`,
        [meal.rows[0]!.id],
      );
      expect(await invitations.findStationEdition(station.rows[0]!.id)).toBe(edition!.id);

      const eligibility = new PgEligibilityUnitOfWork(query);
      const permission = await client.query(
        `SELECT r.role_key FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
         WHERE p.permission_key = 'eligibility.decide'`,
      );
      expect(permission.rows.map((row) => row.role_key)).toEqual(['system_administrator']);

      const startNumber = (await client.query<{ n: number | null }>('SELECT last_number AS n FROM sangam_id_counters WHERE id_year = 2026')).rows[0]?.n ?? 0;
      const assigned: string[] = [];
      for (const person of people) {
        const row = await eligibility.lockEligibility(person.registrationId, person.participantId);
        expect(row).toMatchObject({ status: 'pending', sangamId: null, editionId: edition!.id, editionTimeZone: 'Asia/Kolkata' });
        expect(await eligibility.recordDecision(row!.id, { status: 'eligible', decidedByUserId: adminId, reasonCode: null })).toBeInstanceOf(Date);
        const sequence = await eligibility.nextSangamIdNumber(2026);
        const result = await eligibility.assignSangamId(person.participantId, formatSangamId(2026, sequence));
        expect(result.sangamId).toMatch(SANGAM_ID_PATTERN);
        assigned.push(result.sangamId);
      }
      expect(assigned).toEqual([1, 2, 3].map((offset) => formatSangamId(2026, startNumber + offset)));
      if (startNumber === 0) expect(assigned).toEqual(['SGM-2026-0001', 'SGM-2026-0002', 'SGM-2026-0003']);
      await expect(eligibility.assignSangamId(people[0]!.participantId, 'SGM-2026-9998')).rejects.toThrow('already has a Sangam ID');

      const decided = await eligibility.lockEligibility(people[0]!.registrationId, people[0]!.participantId);
      expect(decided).toMatchObject({ status: 'eligible', sangamId: assigned[0] });

      await client.query('SAVEPOINT duplicate_id');
      const other = await registrations.insertParticipant({ displayName: 'Dup', email: `dup-${suffix}@example.org`, phone: '9876543210', city: 'Pune', gender: null });
      await expect(eligibility.assignSangamId(other, assigned[0]!)).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT duplicate_id');
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('issues QR credentials and meals only to eligible participants and redeems once, then rolls back', async () => {
    const query = queryOf(client);
    const keyring = QrKeyring.forSecret('db-spec-qr-signing-secret-0123456789abcdef');
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      await ensureMigration0004(client);
      const suffix = randomUUID().slice(0, 8);
      const auth = new PgAuthUnitOfWork(query);
      const adminId = await auth.insertUser(`db4b-admin-${suffix}@example.org`);
      const organizerId = await auth.insertUser(`db4b-lead-${suffix}@example.org`);
      const volunteerUserId = await auth.insertUser(`db4b-scan-${suffix}@example.org`);

      const editions = new PgEditionsUnitOfWork(query);
      const edition = (await editions.insertEdition({
        editionKey: `db4b-${suffix}`,
        displayName: 'DB 4B edition',
        timeZone: 'Asia/Kolkata',
        startsAt: new Date('2026-12-20T03:30:00Z'),
        endsAt: null,
      }))!;
      const volunteerRole = (await auth.findRoleId('volunteer'))!;
      await auth.assignRole({ userId: volunteerUserId, roleId: volunteerRole, editionId: edition.id, assignedByUserId: organizerId, reason: 'db-spec' });
      await auth.ensureVolunteerProfile(volunteerUserId, `db4b-scan-${suffix}@example.org`);
      await auth.ensureVolunteerProfile(volunteerUserId, 'second call keeps the first row');

      const registrations = new PgRegistrationsUnitOfWork(query);
      const person = async (name: string, registrationType = 'individual') => {
        const email = `db4b-${name}-${suffix}@example.org`;
        const participantId = await registrations.insertParticipant({ displayName: name, email, phone: '9876543210', city: 'Pune', gender: null });
        const reference = generateRegistrationReference();
        const registrationId = (await registrations.insertRegistration({
          reference,
          editionId: edition.id,
          participantId,
          registrationType,
          fullName: name,
          email,
          phone: '9876543210',
          city: 'Pune',
          age: 19,
          gender: null,
          institution: 'School',
          payloadVersion: 'website-v1',
        }))!;
        await registrations.insertPendingEligibility(registrationId, participantId);
        return { participantId, registrationId, reference, email };
      };
      const eligible = await person('eligible');
      const pending = await person('pending');
      const official = await person('official', 'official');

      // Eligibility decision issues the credential in the same unit.
      const eligibility = new PgEligibilityUnitOfWork(query);
      let sangamId = '';
      for (const target of [eligible, official]) {
        const row = (await eligibility.lockEligibility(target.registrationId, target.participantId))!;
        await eligibility.recordDecision(row.id, { status: 'eligible', decidedByUserId: adminId, reasonCode: null });
        const assigned = await eligibility.assignSangamId(target.participantId, formatSangamId(2026, await eligibility.nextSangamIdNumber(2026)));
        if (target === eligible) sangamId = assigned.sangamId;
      }
      const credential = await eligibility.qrCredentials.insert({ participantId: eligible.participantId, editionId: edition.id, wrappedKey: keyring.newWrappedKey() });
      expect(credential?.id).toEqual(expect.any(String));
      expect(
        await eligibility.qrCredentials.insert({ participantId: eligible.participantId, editionId: edition.id, wrappedKey: keyring.newWrappedKey() }),
      ).toBeNull();
      expect(await eligibility.qrCredentials.findActive(eligible.participantId, edition.id)).toEqual(credential);

      const listed = await eligibility.listRegistrations({ editionId: edition.id, eligibility: null, registrationType: null, afterId: null, limit: 10 });
      expect(listed).toHaveLength(3);
      expect(listed.find((row) => row.participantId === eligible.participantId)).toMatchObject({
        sangamId,
        eligibility: 'eligible',
        hasActiveCredential: true,
        registrationReference: eligible.reference,
      });
      expect(
        (await eligibility.listRegistrations({ editionId: edition.id, eligibility: 'pending', registrationType: null, afterId: null, limit: 10 })).map(
          (row) => row.participantId,
        ),
      ).toEqual([pending.participantId]);
      expect(
        (await eligibility.listRegistrations({ editionId: edition.id, eligibility: null, registrationType: 'official', afterId: null, limit: 10 })).map(
          (row) => row.participantId,
        ),
      ).toEqual([official.participantId]);
      const firstPage = await eligibility.listRegistrations({ editionId: edition.id, eligibility: null, registrationType: null, afterId: null, limit: 2 });
      const nextPage = await eligibility.listRegistrations({
        editionId: edition.id,
        eligibility: null,
        registrationType: null,
        afterId: firstPage[1]!.eligibilityId,
        limit: 2,
      });
      expect([...firstPage, ...nextPage].map((row) => row.eligibilityId)).toEqual(listed.map((row) => row.eligibilityId));

      // Backfill finds the eligible official without a credential, never the pending athlete.
      const qr = new PgQrUnitOfWork(query);
      expect(await qr.lockEligibleWithoutCredential(edition.id)).toEqual([official.participantId]);
      const athleteUserId = await auth.insertUser(eligible.email);
      expect(await auth.linkParticipantsByEmail(athleteUserId, eligible.email)).toBe(1);
      expect(await qr.linkedParticipantIds(athleteUserId)).toEqual([eligible.participantId]);
      const [display] = await qr.listActiveCredentials(eligible.participantId);
      expect(display).toMatchObject({ id: credential!.id, editionId: edition.id, eligible: true });
      // The stored wrapped key round-trips through BYTEA and signs the same static token every time.
      const token = keyring.token(display!.id, display!.wrappedKey);
      expect(token).toMatch(new RegExp(`^v1\\.${display!.id}\\.[A-Za-z0-9_-]{43}$`));
      expect(keyring.token(display!.id, (await qr.listActiveCredentials(eligible.participantId))[0]!.wrappedKey)).toBe(token);
      expect(keyring.check(keyring.parse(token)!, display!.wrappedKey)).toBe('valid');
      expect(keyring.check(keyring.parse(token)!, keyring.newWrappedKey())).toBe('invalid');

      // Meal service, station, lifecycle trigger, and entitlement issuance.
      const meals = new PgMealsUnitOfWork(query);
      const created = await meals.insertMealService({
        editionId: edition.id,
        serviceKey: 'lunch-1',
        mealPeriod: 'lunch',
        serviceDate: '2026-12-20',
        startsAt: null,
        endsAt: null,
        locationName: 'Hall A',
      });
      if (!('row' in created)) throw new Error('meal service was not created');
      expect(created.row).toMatchObject({ serviceDate: '2026-12-20', status: 'draft' });
      const base = { editionId: edition.id, startsAt: null, endsAt: null, locationName: null };
      expect(await meals.insertMealService({ ...base, serviceKey: 'lunch-1', mealPeriod: 'dinner', serviceDate: '2026-12-21' })).toEqual({ conflict: 'service_key' });
      expect(await meals.insertMealService({ ...base, serviceKey: 'lunch-2', mealPeriod: 'lunch', serviceDate: '2026-12-20' })).toEqual({ conflict: 'period' });
      const station = (await meals.insertStation(created.row.id, 'A-1', 'Counter A'))!;
      expect(await meals.insertStation(created.row.id, 'A-1', 'Again')).toBeNull();

      const issued = await meals.issueEntitlements({
        mealServiceId: created.row.id,
        editionId: edition.id,
        issuedByUserId: organizerId,
        requested: [eligible, pending].map((row) => ({ participantId: row.participantId, registrationId: null })).concat([
          { participantId: volunteerUserId, registrationId: null },
          { participantId: organizerId, registrationId: null },
        ]),
        registrationTypes: null,
      });
      expect(issued).toEqual([{ participantId: eligible.participantId, entitlementId: expect.any(String) }]);
      const byRule = await meals.issueEntitlements({
        mealServiceId: created.row.id,
        editionId: edition.id,
        issuedByUserId: organizerId,
        requested: null,
        registrationTypes: null,
      });
      expect(byRule.find((row) => row.participantId === eligible.participantId)?.entitlementId).toBeNull();
      expect(byRule.find((row) => row.participantId === official.participantId)?.entitlementId).toEqual(expect.any(String));
      expect(byRule.map((row) => row.participantId)).not.toContain(pending.participantId);
      const holders = await client.query<{ participant_id: string }>('SELECT participant_id FROM food_entitlements WHERE meal_service_id = $1', [created.row.id]);
      expect(holders.rows.map((row) => row.participant_id).sort()).toEqual([eligible.participantId, official.participantId].sort());

      expect((await meals.updateMealServiceStatus(created.row.id, 'open')).status).toBe('open');
      await client.query('SAVEPOINT lifecycle');
      await expect(meals.updateMealServiceStatus(created.row.id, 'draft')).rejects.toMatchObject({ code: '23514' });
      await client.query('ROLLBACK TO SAVEPOINT lifecycle');

      // Volunteer assignment.
      const volunteers = new PgVolunteersUnitOfWork(query);
      const profile = (await volunteers.findVolunteerInEdition((await volunteers.findProfileIdByUser(volunteerUserId))!, edition.id))!;
      expect(profile).toMatchObject({ userId: volunteerUserId, displayName: `db4b-scan-${suffix}@example.org`, status: 'active' });
      const assignmentInput = {
        volunteerId: profile.id,
        editionId: edition.id,
        assignmentType: 'food_distribution',
        mealServiceId: created.row.id,
        stationId: station.id,
        startsAt: null,
        endsAt: null,
        assignedByUserId: organizerId,
      };
      expect(await volunteers.hasActiveDuplicate(assignmentInput)).toBe(false);
      const assignment = await volunteers.insertAssignment(assignmentInput);
      expect(await volunteers.hasActiveDuplicate(assignmentInput)).toBe(true);
      expect(await volunteers.listVolunteers(edition.id, null, 10)).toEqual([
        { id: profile.id, displayName: profile.displayName, status: 'active', activeAssignmentCount: 1 },
      ]);
      expect((await volunteers.listOwnAssignments(profile.id, null, null, 10))[0]).toMatchObject({
        id: assignment.id,
        mealService: { id: created.row.id, mealPeriod: 'lunch', serviceDate: '2026-12-20', status: 'open' },
        station: { id: station.id, displayName: 'Counter A' },
      });

      // Scanner: resolve, lock, record, redeem, and refuse a second redemption.
      const scanner = new PgScannerUnitOfWork(query);
      expect(await scanner.findVolunteerProfileId(volunteerUserId)).toBe(profile.id);
      expect(await scanner.listActiveAssignments(profile.id, 'food_distribution')).toEqual([
        { id: assignment.id, editionId: edition.id, mealServiceId: created.row.id, stationId: station.id },
      ]);
      expect(await scanner.listActiveAssignments(profile.id, 'identity_verify')).toEqual([]);
      expect(await scanner.findCredential(credential!.id)).toMatchObject({ participantId: eligible.participantId, revoked: false });
      expect(await scanner.resolveManualReference(sangamId, edition.id)).toBe(eligible.participantId);
      expect(await scanner.resolveManualReference(pending.reference, edition.id)).toBe(pending.participantId);
      expect(await scanner.resolveManualReference('SGM-2026-9999', edition.id)).toBeNull();
      expect(await scanner.isEligible(eligible.participantId, edition.id)).toBe(true);
      expect(await scanner.isEligible(pending.participantId, edition.id)).toBe(false);
      expect(await scanner.lockActiveEntitlement(created.row.id, pending.participantId)).toBeNull();
      const entitlementId = (await scanner.lockActiveEntitlement(created.row.id, eligible.participantId))!;
      expect(await scanner.findRedemption(entitlementId)).toBeNull();

      const clientEventId = randomUUID();
      const attempt = await scanner.insertScanAttempt({
        clientEventId,
        volunteerAssignmentId: assignment.id,
        scannerUserId: volunteerUserId,
        credentialId: credential!.id,
        participantId: eligible.participantId,
        entryChannel: 'qr',
        purpose: 'food_redemption',
        result: 'redeemed',
        presentedTokenDigest: scanDigest(token),
        manualReferenceDigest: null,
        clientScannedAt: new Date(),
        requestFingerprint: Buffer.alloc(32, 7),
        failureCode: null,
      });
      const redemption = await scanner.insertRedemption({
        entitlementId,
        scanAttemptId: attempt.id,
        redeemedByUserId: volunteerUserId,
        volunteerAssignmentId: assignment.id,
        stationId: station.id,
        idempotencyKey: clientEventId,
      });
      expect(await scanner.findRedemption(entitlementId)).toMatchObject({ id: redemption.id, redeemedByUserId: volunteerUserId, stationName: 'Counter A' });
      const stored = await client.query<{ presented_token_digest: Buffer }>('SELECT presented_token_digest FROM scan_attempts WHERE id = $1', [attempt.id]);
      expect(stored.rows[0]!.presented_token_digest.equals(scanDigest(token))).toBe(true);

      await client.query('SAVEPOINT duplicate_redemption');
      await expect(
        scanner.insertRedemption({
          entitlementId,
          scanAttemptId: attempt.id,
          redeemedByUserId: volunteerUserId,
          volunteerAssignmentId: assignment.id,
          stationId: station.id,
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT duplicate_redemption');
      await client.query('SAVEPOINT duplicate_event');
      await expect(
        scanner.insertScanAttempt({
          clientEventId,
          volunteerAssignmentId: null,
          scannerUserId: volunteerUserId,
          credentialId: null,
          participantId: null,
          entryChannel: 'manual',
          purpose: 'identity_verify',
          result: 'denied',
          presentedTokenDigest: null,
          manualReferenceDigest: scanDigest(sangamId),
          clientScannedAt: new Date(),
          requestFingerprint: Buffer.alloc(32, 8),
          failureCode: 'ASSIGNMENT_REQUIRED',
        }),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query('ROLLBACK TO SAVEPOINT duplicate_event');
    } finally {
      await client.query('ROLLBACK');
    }
  });

  it('gives concurrent decisions consecutive numbers across connections', async (context) => {
    // Two connections only share the counter table once 0004 is committed by `npm run migrate`.
    if (migration0004Pending) context.skip();
    const [a, b] = [connect(), connect()];
    await Promise.all([a.connect(), b.connect()]);
    try {
      await a.query('BEGIN');
      await b.query('BEGIN');
      const first = await new PgEligibilityUnitOfWork(queryOf(a)).nextSangamIdNumber(9999);
      const waiting = new PgEligibilityUnitOfWork(queryOf(b)).nextSangamIdNumber(9999);
      const raced = await Promise.race([waiting.then(() => 'finished'), new Promise((resolve) => setTimeout(() => resolve('blocked'), 300))]);
      expect(raced).toBe('blocked');
      await a.query('COMMIT');
      expect(await waiting).toBe(first + 1);
      await b.query('ROLLBACK');
      await a.query('DELETE FROM sangam_id_counters WHERE id_year = 9999');
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
  });
});

describe.skipIf(!DATABASE_URL)('Phase 5 schedules, results, and leaderboards on PostgreSQL', () => {
  const client = connect();
  let before: Record<string, number>;

  beforeAll(async () => {
    await client.connect();
    before = await rowCounts(client);
  });

  afterAll(async () => {
    try {
      expect(await rowCounts(client)).toEqual(before);
    } finally {
      await client.end();
    }
  });

  it('creates a schedule, finalizes results, ranks the points table, and rejects unknown fields and other roles', async () => {
    const unknown = createVenueBodySchema.safeParse({
      editionId: '00000000-0000-4000-8000-000000000001',
      venueKey: 'main-ground',
      displayName: 'Main ground',
      kind: 'venue',
      note: 'extra',
    });
    expect(unknown.success).toBe(false);
    if (!unknown.success) {
      expect(problemFromZod(unknown.error).problem.errors[0]).toMatchObject({ field: 'note', code: 'UNKNOWN_FIELD' });
    }

    const query = queryOf(client);
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      await ensureMigration0004(client);
      await ensureMigration0005(client);
      const suffix = randomUUID().slice(0, 8);
      const auth = new PgAuthUnitOfWork(query);
      const organizerId = await auth.insertUser(`db-spec-organizer-${suffix}@example.org`);
      const editions = new PgEditionsUnitOfWork(query);
      const edition = await editions.insertEdition({
        editionKey: `db-phase5-${suffix}`,
        displayName: 'Phase 5 edition',
        timeZone: 'Asia/Kolkata',
        startsAt: new Date('2026-12-20T03:30:00Z'),
        endsAt: new Date('2026-12-21T12:30:00Z'),
      });
      await editions.attachEvents(edition!.id, EVENT_CATALOG, organizerId);
      const events = await editions.listEvents(edition!.id);
      const athletics = events.find((event) => event.key === 'athletics')!;
      await editions.updateEventStatus(athletics.id, 'published');

      const service = new CompetitionService(
        new (class extends CompetitionRepository {
          transaction<T>(work: (unit: CompetitionUnitOfWork) => Promise<T>): Promise<T> {
            return work(new PgCompetitionUnitOfWork(query));
          }
        })(),
      );
      const organizer = staffActor(organizerId, 'organizer', edition!.id);
      const volunteer = staffActor(randomUUID(), 'volunteer', edition!.id);
      const venueBody = createVenueBodySchema.parse({ editionId: edition!.id, venueKey: 'main-ground', displayName: 'Main ground', kind: 'venue' });
      await expect(service.createVenue({ actor: volunteer, body: venueBody, requestId: 'req_phase5' })).rejects.toMatchObject({
        problem: { code: 'FORBIDDEN' },
      });
      const venue = await service.createVenue({ actor: organizer, body: venueBody, requestId: 'req_phase5' });
      const court = await service.createVenue({
        actor: organizer,
        body: createVenueBodySchema.parse({
          editionId: edition!.id,
          venueKey: 'court-1',
          displayName: 'Court 1',
          kind: 'court',
          parentVenueId: venue.venueId,
        }),
        requestId: 'req_phase5',
      });
      const schedule = await service.createSchedule({
        actor: organizer,
        eventId: athletics.id,
        body: createScheduleBodySchema.parse({
          scheduleKey: 'heat-1',
          title: 'Heat 1',
          startsAt: '2026-12-20T09:00:00+05:30',
          endsAt: '2026-12-20T11:00:00+05:30',
          venueId: court.venueId,
          status: 'published',
        }),
        requestId: 'req_phase5',
      });
      expect(schedule).toMatchObject({ status: 'published', version: 1, eventKey: 'athletics' });
      expect((await service.listPublicSchedules({ editionId: edition!.id, eventId: athletics.id })).schedules).toHaveLength(1);

      const unit = new PgCompetitionUnitOfWork(query);
      const first = await unit.insertFixture({
        editionId: edition!.id,
        eventId: athletics.id,
        scheduleId: schedule.scheduleId,
        venueId: court.venueId,
        fixtureKey: 'ath-1',
        roundLabel: 'Pool',
        matchNumber: 1,
        sideAName: 'A',
        sideBName: 'B',
        sideAInstitutionKey: 'city school',
        sideAInstitutionName: 'City School',
        sideBInstitutionKey: 'river club',
        sideBInstitutionName: 'River Club',
        startsAt: null,
        createdByUserId: organizerId,
      });
      const second = await unit.insertFixture({
        editionId: edition!.id,
        eventId: athletics.id,
        scheduleId: null,
        venueId: null,
        fixtureKey: 'ath-2',
        roundLabel: 'Pool',
        matchNumber: 2,
        sideAName: 'H',
        sideBName: 'R',
        sideAInstitutionKey: 'hill academy',
        sideAInstitutionName: 'Hill Academy',
        sideBInstitutionKey: 'river club',
        sideBInstitutionName: 'River Club',
        startsAt: null,
        createdByUserId: organizerId,
      });
      expect('row' in first && 'row' in second).toBe(true);
      if (!('row' in first) || !('row' in second)) return;
      await service.recordResult({
        actor: organizer,
        fixtureId: first.row.id,
        body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true }),
        requestId: 'req_phase5',
      });
      const board = await service.recordResult({
        actor: organizer,
        fixtureId: second.row.id,
        body: recordResultBodySchema.parse({ expectedVersion: 1, scoreA: 2, scoreB: 0, finalize: true }),
        requestId: 'req_phase5',
      });
      const stored = await client.query<{
        institution_key: string;
        institution_name: string;
        played: number;
        wins: number;
        draws: number;
        losses: number;
        points: number;
        score_for: number;
        score_against: number;
      }>(
        `SELECT institution_key, institution_name, played, wins, draws, losses, points, score_for, score_against
         FROM event_standings
         WHERE event_id = $1
         ORDER BY points DESC, (score_for - score_against) DESC, score_for DESC, wins DESC, institution_name ASC, institution_key ASC`,
        [athletics.id],
      );
      const ranked = rankStandings(
        stored.rows.map((row) => ({
          institutionKey: row.institution_key,
          institutionName: row.institution_name,
          played: row.played,
          wins: row.wins,
          draws: row.draws,
          losses: row.losses,
          points: row.points,
          scoreFor: row.score_for,
          scoreAgainst: row.score_against,
        })),
      );
      expect(ranked.map((row) => [row.rank, row.institutionName, row.points])).toEqual([
        [1, 'City School', 3],
        [1, 'Hill Academy', 3],
        [3, 'River Club', 0],
      ]);
      expect(board.standings?.map((row) => [row.rank, row.institutionName])).toEqual(ranked.map((row) => [row.rank, row.institutionName]));

      await client.query('SAVEPOINT bad_parent');
      await expect(
        client.query(
          `INSERT INTO venues (edition_id, parent_venue_id, venue_key, display_name, kind, status)
           VALUES ($1, $2, 'nested-court', 'Nested', 'court', 'active')`,
          [edition!.id, court.venueId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query('ROLLBACK TO SAVEPOINT bad_parent');

      await client.query('SAVEPOINT bad_result');
      await expect(client.query(`UPDATE fixtures SET status = 'cancelled' WHERE id = $1`, [first.row.id])).rejects.toMatchObject({ code: '23514' });
      await client.query('ROLLBACK TO SAVEPOINT bad_result');
    } finally {
      await client.query('ROLLBACK');
    }
  });
});
