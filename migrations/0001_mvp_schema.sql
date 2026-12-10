-- Sangam MVP schema from Documentation/DATABASE_SCHEMA.md.
-- Primary keys use PostgreSQL 18 uuidv7() so index inserts stay time-ordered.
-- Deferred and not created here: institutions, institution_aliases,
-- participant_institutions, event categories, scanner devices, event check-ins,
-- notifications, notification deliveries, outbox, and verification or recovery tokens.
-- institution_id is stored without a foreign key. The event-category column and the
-- scanner-device column are omitted. Sync columns on scan attempts are reserved names.

CREATE TABLE editions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_key varchar(40) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  status varchar(24) NOT NULL,
  registration_opens_at timestamptz,
  registration_closes_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  time_zone varchar(64) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT editions_status_chk CHECK (status IN ('draft', 'active', 'closed')),
  CONSTRAINT editions_key_chk CHECK (btrim(edition_key) <> '' AND btrim(display_name) <> '' AND btrim(time_zone) <> ''),
  CONSTRAINT editions_version_chk CHECK (version >= 1),
  CONSTRAINT editions_window_order_chk CHECK (
    registration_opens_at IS NULL
    OR registration_closes_at IS NULL
    OR registration_opens_at <= registration_closes_at
  ),
  CONSTRAINT editions_active_window_chk CHECK (
    status <> 'active'
    OR (registration_opens_at IS NOT NULL AND registration_closes_at IS NOT NULL)
  )
);

CREATE INDEX editions_status_starts_idx ON editions (status, starts_at);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  status varchar(24) NOT NULL,
  primary_email varchar(320),
  primary_email_verified_at timestamptz,
  primary_phone varchar(32),
  primary_phone_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_authenticated_at timestamptz,
  disabled_at timestamptz,
  CONSTRAINT users_status_chk CHECK (status IN ('pending', 'active', 'locked', 'disabled', 'deleted'))
);

CREATE INDEX users_status_idx ON users (status);
CREATE INDEX users_created_at_idx ON users (created_at);
CREATE INDEX users_primary_email_idx ON users (primary_email) WHERE primary_email IS NOT NULL;
CREATE INDEX users_primary_phone_idx ON users (primary_phone) WHERE primary_phone IS NOT NULL;

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  role_key varchar(60) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  description text,
  is_system_role boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_key_chk CHECK (btrim(role_key) <> '' AND btrim(display_name) <> '')
);

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  permission_key varchar(100) NOT NULL UNIQUE,
  description text NOT NULL,
  sensitivity varchar(20) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permissions_key_chk CHECK (btrim(permission_key) <> '' AND btrim(description) <> ''),
  CONSTRAINT permissions_sensitivity_chk CHECK (sensitivity IN ('normal', 'sensitive', 'privileged'))
);

CREATE TABLE sports (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  sport_key varchar(60) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  description text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sports_key_chk CHECK (btrim(sport_key) <> '' AND btrim(display_name) <> '')
);

CREATE INDEX sports_active_name_idx ON sports (active, display_name);

CREATE TABLE accessibility_need_types (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  need_key varchar(60) NOT NULL UNIQUE,
  display_name varchar(120) NOT NULL,
  description text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT need_types_key_chk CHECK (btrim(need_key) <> '' AND btrim(display_name) <> '')
);

CREATE INDEX need_types_active_name_idx ON accessibility_need_types (active, display_name);

CREATE TABLE consent_types (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  consent_key varchar(60) NOT NULL,
  version varchar(40) NOT NULL,
  display_text text NOT NULL,
  purpose text NOT NULL,
  required_by_policy boolean NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_types_key_version_uq UNIQUE (consent_key, version),
  CONSTRAINT consent_types_text_chk CHECK (
    btrim(consent_key) <> ''
    AND btrim(version) <> ''
    AND btrim(display_text) <> ''
    AND btrim(purpose) <> ''
  )
);

CREATE INDEX consent_types_key_effective_idx ON consent_types (consent_key, effective_from);

CREATE TABLE food_preference_types (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  preference_key varchar(32) NOT NULL UNIQUE,
  display_name varchar(80) NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT food_preference_types_key_chk CHECK (btrim(preference_key) <> '' AND btrim(display_name) <> '')
);

CREATE TABLE user_authenticators (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  method varchar(24) NOT NULL CHECK (method = 'google_oauth'),
  issuer varchar(255) NOT NULL,
  provider_subject varchar(255) NOT NULL,
  email_at_link varchar(320) NOT NULL,
  email_verified_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT user_authenticators_subject_uq UNIQUE (issuer, provider_subject),
  CONSTRAINT user_authenticators_text_chk CHECK (
    btrim(issuer) <> '' AND btrim(provider_subject) <> '' AND btrim(email_at_link) <> ''
  )
);

CREATE INDEX user_authenticators_user_idx ON user_authenticators (user_id);
CREATE INDEX user_authenticators_email_idx ON user_authenticators (email_at_link);

CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  token_digest bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_seen_at timestamptz,
  client_label varchar(120),
  ip_address inet,
  CONSTRAINT user_sessions_digest_chk CHECK (octet_length(token_digest) > 0)
);

CREATE INDEX user_sessions_user_expires_idx ON user_sessions (user_id, expires_at);
CREATE INDEX user_sessions_expires_idx ON user_sessions (expires_at);

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  permission_id uuid NOT NULL REFERENCES permissions (id) ON DELETE RESTRICT,
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  PRIMARY KEY (role_id, permission_id)
);

CREATE INDEX role_permissions_permission_idx ON role_permissions (permission_id);
CREATE INDEX role_permissions_granted_by_idx ON role_permissions (granted_by_user_id);

CREATE TABLE user_role_assignments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  edition_id uuid REFERENCES editions (id) ON DELETE RESTRICT,
  assigned_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  reason text
);

CREATE UNIQUE INDEX role_assignments_active_scoped_uq
  ON user_role_assignments (user_id, role_id, edition_id)
  WHERE revoked_at IS NULL AND edition_id IS NOT NULL;
CREATE UNIQUE INDEX role_assignments_active_global_uq
  ON user_role_assignments (user_id, role_id)
  WHERE revoked_at IS NULL AND edition_id IS NULL;
CREATE INDEX role_assignments_user_idx ON user_role_assignments (user_id, revoked_at, expires_at);
CREATE INDEX role_assignments_edition_idx ON user_role_assignments (edition_id, role_id, revoked_at);
CREATE INDEX role_assignments_role_idx ON user_role_assignments (role_id);
CREATE INDEX role_assignments_assigned_by_idx ON user_role_assignments (assigned_by_user_id);

CREATE TABLE participants (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  sangam_id varchar(40),
  status varchar(24) NOT NULL,
  display_name varchar(200) NOT NULL,
  primary_email varchar(320),
  primary_phone varchar(32),
  city varchar(120),
  gender varchar(40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sangam_id_assigned_at timestamptz,
  CONSTRAINT participants_name_chk CHECK (btrim(display_name) <> ''),
  CONSTRAINT participants_sangam_id_chk CHECK (
    (sangam_id IS NULL AND sangam_id_assigned_at IS NULL)
    OR (
      sangam_id IS NOT NULL
      AND btrim(sangam_id) <> ''
      AND sangam_id_assigned_at IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX participants_sangam_id_uq ON participants (sangam_id) WHERE sangam_id IS NOT NULL;
CREATE INDEX participants_status_name_idx ON participants (status, display_name);

CREATE TABLE participant_account_links (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  relationship_type varchar(24) NOT NULL CHECK (relationship_type = 'email_match'),
  is_primary boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE UNIQUE INDEX account_links_active_pair_uq
  ON participant_account_links (user_id, participant_id)
  WHERE revoked_at IS NULL;
CREATE INDEX account_links_participant_idx ON participant_account_links (participant_id, revoked_at);
CREATE INDEX account_links_user_idx ON participant_account_links (user_id, revoked_at);

CREATE TABLE participant_registrations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_reference varchar(40) NOT NULL UNIQUE,
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  registration_type varchar(24) NOT NULL,
  status varchar(24) NOT NULL,
  submitted_at timestamptz,
  applicant_full_name varchar(200),
  applicant_email varchar(320),
  applicant_phone varchar(32),
  city varchar(120),
  age_at_registration smallint,
  gender varchar(40),
  institution_id uuid,
  institution_name_submitted varchar(200),
  team_name_submitted varchar(160),
  accompanying_participant_id uuid REFERENCES participants (id) ON DELETE RESTRICT,
  accompanying_name_submitted varchar(200),
  submitted_payload_version varchar(40),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registrations_reference_chk CHECK (btrim(registration_reference) <> ''),
  CONSTRAINT registrations_type_chk CHECK (
    registration_type IN ('individual', 'team', 'escort', 'official', 'volunteer')
  ),
  CONSTRAINT registrations_age_chk CHECK (
    age_at_registration IS NULL OR age_at_registration BETWEEN 0 AND 199
  ),
  CONSTRAINT registrations_submitted_chk CHECK (
    submitted_at IS NULL
    OR (
      applicant_full_name IS NOT NULL
      AND btrim(applicant_full_name) <> ''
      AND applicant_email IS NOT NULL
      AND applicant_phone IS NOT NULL
      AND submitted_payload_version IS NOT NULL
      AND btrim(submitted_payload_version) <> ''
    )
  )
);

COMMENT ON COLUMN participant_registrations.institution_id IS
  'Reserved nullable institution reference. No target table and no foreign key in the MVP migration.';

CREATE INDEX registrations_edition_status_idx ON participant_registrations (edition_id, status, submitted_at);
CREATE INDEX registrations_participant_idx ON participant_registrations (participant_id, edition_id);
CREATE INDEX registrations_institution_idx ON participant_registrations (institution_id, edition_id);
CREATE INDEX registrations_type_status_idx ON participant_registrations (registration_type, status);
CREATE INDEX registrations_accompanying_idx ON participant_registrations (accompanying_participant_id);

CREATE TABLE registration_emergency_contacts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  name varchar(200) NOT NULL,
  relationship_to_participant varchar(100) NOT NULL,
  phone varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT emergency_contacts_text_chk CHECK (
    btrim(name) <> '' AND btrim(relationship_to_participant) <> '' AND btrim(phone) <> ''
  )
);

CREATE INDEX emergency_contacts_registration_idx ON registration_emergency_contacts (registration_id);

CREATE TABLE registration_approval_history (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  from_status varchar(24) NOT NULL,
  to_status varchar(24) NOT NULL,
  decision varchar(24) NOT NULL,
  reason_code varchar(60),
  staff_note text,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  acted_at timestamptz NOT NULL,
  request_id varchar(80),
  CONSTRAINT approval_history_decision_chk CHECK (
    decision IN ('submitted', 'approved', 'rejected', 'waitlisted', 'correction_requested', 'cancelled')
  )
);

CREATE INDEX approval_history_registration_idx ON registration_approval_history (registration_id, acted_at DESC);
CREATE INDEX approval_history_actor_idx ON registration_approval_history (actor_user_id, acted_at DESC);

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  team_name varchar(160) NOT NULL,
  captain_participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT teams_name_chk CHECK (btrim(team_name) <> '')
);

CREATE INDEX teams_registration_idx ON teams (registration_id);
CREATE INDEX teams_captain_idx ON teams (captain_participant_id);

CREATE TABLE team_members (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  team_id uuid NOT NULL REFERENCES teams (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  member_name_at_submission varchar(200) NOT NULL,
  age_at_submission smallint,
  sort_order smallint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT team_members_participant_uq UNIQUE (team_id, participant_id),
  CONSTRAINT team_members_sort_uq UNIQUE (team_id, sort_order),
  CONSTRAINT team_members_name_chk CHECK (btrim(member_name_at_submission) <> ''),
  CONSTRAINT team_members_age_chk CHECK (age_at_submission IS NULL OR age_at_submission BETWEEN 0 AND 199),
  CONSTRAINT team_members_sort_chk CHECK (sort_order >= 0)
);

CREATE INDEX team_members_participant_idx ON team_members (participant_id);

CREATE TABLE registration_participant_eligibility (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  team_member_id uuid REFERENCES team_members (id) ON DELETE RESTRICT,
  status varchar(24) NOT NULL,
  decided_by_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  decided_at timestamptz,
  reason_code varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT eligibility_registration_participant_key UNIQUE (registration_id, participant_id),
  CONSTRAINT eligibility_status_chk CHECK (status IN ('pending', 'eligible', 'denied', 'withdrawn'))
);

CREATE INDEX eligibility_registration_status_idx ON registration_participant_eligibility (registration_id, status);
CREATE INDEX eligibility_participant_status_idx ON registration_participant_eligibility (participant_id, status);
CREATE INDEX eligibility_team_member_idx ON registration_participant_eligibility (team_member_id);
CREATE INDEX eligibility_decided_by_idx ON registration_participant_eligibility (decided_by_user_id);

CREATE TABLE duplicate_reviews (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  registration_id uuid REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  candidate_participant_id uuid REFERENCES participants (id) ON DELETE RESTRICT,
  status varchar(24) NOT NULL,
  match_reason_code varchar(60) NOT NULL,
  opened_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  decision_note text,
  CONSTRAINT duplicate_reviews_status_chk CHECK (status IN ('open', 'kept_separate', 'linked', 'dismissed')),
  CONSTRAINT duplicate_reviews_reason_chk CHECK (btrim(match_reason_code) <> '')
);

CREATE INDEX duplicate_reviews_status_idx ON duplicate_reviews (status, opened_at);
CREATE INDEX duplicate_reviews_candidate_idx ON duplicate_reviews (candidate_participant_id);
CREATE INDEX duplicate_reviews_edition_idx ON duplicate_reviews (edition_id);
CREATE INDEX duplicate_reviews_registration_idx ON duplicate_reviews (registration_id);
CREATE INDEX duplicate_reviews_decided_by_idx ON duplicate_reviews (decided_by_user_id);

CREATE TABLE accessibility_records (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  registration_id uuid REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  disability_category varchar(48),
  disability_category_other text,
  udid_or_certificate_number_encrypted bytea,
  assistive_devices text,
  accessibility_notes text,
  recorded_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  recorded_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  superseded_at timestamptz,
  CONSTRAINT accessibility_records_category_chk CHECK (
    disability_category IS NULL
    OR disability_category IN (
      'locomotor', 'visual', 'hearing-speech', 'intellectual-developmental', 'multiple', 'other'
    )
  )
);

CREATE INDEX accessibility_records_participant_idx ON accessibility_records (participant_id, superseded_at);
CREATE INDEX accessibility_records_registration_idx ON accessibility_records (registration_id);
CREATE INDEX accessibility_records_recorded_by_idx ON accessibility_records (recorded_by_user_id);

CREATE TABLE accessibility_need_selections (
  accessibility_record_id uuid NOT NULL REFERENCES accessibility_records (id) ON DELETE RESTRICT,
  need_type_id uuid NOT NULL REFERENCES accessibility_need_types (id) ON DELETE RESTRICT,
  details_encrypted bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (accessibility_record_id, need_type_id)
);

CREATE INDEX need_selections_type_idx ON accessibility_need_selections (need_type_id);

CREATE TABLE consent_records (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  consent_type_id uuid NOT NULL REFERENCES consent_types (id) ON DELETE RESTRICT,
  choice varchar(12) NOT NULL,
  captured_at timestamptz NOT NULL,
  captured_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  capture_channel varchar(24) NOT NULL,
  withdrawn_at timestamptz,
  supersedes_id uuid REFERENCES consent_records (id) ON DELETE RESTRICT,
  CONSTRAINT consent_records_choice_chk CHECK (btrim(choice) <> '' AND btrim(capture_channel) <> '')
);

CREATE INDEX consent_records_participant_idx ON consent_records (participant_id, consent_type_id, captured_at DESC);
CREATE INDEX consent_records_registration_idx ON consent_records (registration_id, captured_at DESC);
CREATE INDEX consent_records_type_idx ON consent_records (consent_type_id);
CREATE INDEX consent_records_captured_by_idx ON consent_records (captured_by_user_id);
CREATE INDEX consent_records_supersedes_idx ON consent_records (supersedes_id);

CREATE TABLE registration_food_preferences (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  preference_type_id uuid NOT NULL REFERENCES food_preference_types (id) ON DELETE RESTRICT,
  other_details text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX food_preferences_registration_idx ON registration_food_preferences (registration_id);
CREATE INDEX food_preferences_type_idx ON registration_food_preferences (preference_type_id);

CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  sport_id uuid NOT NULL REFERENCES sports (id) ON DELETE RESTRICT,
  event_key varchar(80) NOT NULL,
  display_name varchar(160) NOT NULL,
  description text,
  format text,
  venue varchar(200),
  starts_at timestamptz,
  ends_at timestamptz,
  registration_opens_at timestamptz,
  registration_closes_at timestamptz,
  status varchar(24) NOT NULL,
  capacity integer,
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_edition_key_uq UNIQUE (edition_id, event_key),
  CONSTRAINT events_id_edition_key UNIQUE (id, edition_id),
  CONSTRAINT events_key_chk CHECK (btrim(event_key) <> '' AND btrim(display_name) <> ''),
  CONSTRAINT events_status_chk CHECK (status IN ('draft', 'published', 'closed', 'cancelled')),
  CONSTRAINT events_capacity_chk CHECK (capacity IS NULL OR capacity >= 0),
  CONSTRAINT events_schedule_chk CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at <= ends_at)
);

CREATE INDEX events_edition_status_idx ON events (edition_id, status, starts_at);
CREATE INDEX events_sport_edition_idx ON events (sport_id, edition_id);
CREATE INDEX events_created_by_idx ON events (created_by_user_id);

CREATE TABLE event_registrations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  event_id uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
  participant_registration_id uuid NOT NULL REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  status varchar(24) NOT NULL,
  registered_at timestamptz NOT NULL,
  status_updated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_registrations_status_chk CHECK (
    status IN ('selected', 'pending', 'accepted', 'waitlisted', 'withdrawn')
  )
);

CREATE INDEX event_registrations_event_status_idx ON event_registrations (event_id, status);
CREATE INDEX event_registrations_participant_idx ON event_registrations (participant_id, event_id);
CREATE INDEX event_registrations_registration_idx ON event_registrations (participant_registration_id);

CREATE TABLE meal_services (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  service_key varchar(80) NOT NULL,
  meal_period varchar(16) NOT NULL,
  service_date date NOT NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  location_name varchar(160),
  status varchar(20) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meal_services_edition_key_uq UNIQUE (edition_id, service_key),
  CONSTRAINT meal_services_period_uq UNIQUE (edition_id, service_date, meal_period),
  CONSTRAINT meal_services_id_edition_key UNIQUE (id, edition_id),
  CONSTRAINT meal_services_key_chk CHECK (btrim(service_key) <> ''),
  CONSTRAINT meal_services_period_chk CHECK (meal_period IN ('breakfast', 'lunch', 'dinner')),
  CONSTRAINT meal_services_status_chk CHECK (status IN ('draft', 'open', 'closed', 'cancelled'))
);

CREATE INDEX meal_services_schedule_idx ON meal_services (edition_id, service_date, meal_period, status);

CREATE TABLE service_stations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  meal_service_id uuid NOT NULL REFERENCES meal_services (id) ON DELETE RESTRICT,
  station_code varchar(40) NOT NULL,
  display_name varchar(120) NOT NULL,
  status varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_stations_code_uq UNIQUE (meal_service_id, station_code),
  CONSTRAINT service_stations_id_service_key UNIQUE (id, meal_service_id),
  CONSTRAINT service_stations_text_chk CHECK (btrim(station_code) <> '' AND btrim(display_name) <> ''),
  CONSTRAINT service_stations_status_chk CHECK (status IN ('active', 'disabled'))
);

CREATE INDEX service_stations_status_idx ON service_stations (meal_service_id, status);

CREATE TABLE volunteer_profiles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE RESTRICT,
  volunteer_reference varchar(40),
  display_name varchar(200) NOT NULL,
  status varchar(24) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT volunteer_profiles_name_chk CHECK (btrim(display_name) <> '')
);

CREATE UNIQUE INDEX volunteer_profiles_reference_uq
  ON volunteer_profiles (volunteer_reference)
  WHERE volunteer_reference IS NOT NULL;
CREATE INDEX volunteer_profiles_status_idx ON volunteer_profiles (status);

CREATE TABLE volunteer_assignments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  volunteer_id uuid NOT NULL REFERENCES volunteer_profiles (id) ON DELETE RESTRICT,
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  assignment_type varchar(24) NOT NULL,
  event_id uuid REFERENCES events (id) ON DELETE RESTRICT,
  meal_service_id uuid REFERENCES meal_services (id) ON DELETE RESTRICT,
  station_id uuid REFERENCES service_stations (id) ON DELETE RESTRICT,
  starts_at timestamptz,
  ends_at timestamptz,
  assigned_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT volunteer_assign_service_edition_fk
    FOREIGN KEY (meal_service_id, edition_id) REFERENCES meal_services (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT volunteer_assign_station_service_fk
    FOREIGN KEY (station_id, meal_service_id) REFERENCES service_stations (id, meal_service_id) ON DELETE RESTRICT,
  CONSTRAINT volunteer_assignments_scope_chk CHECK (
    (
      assignment_type = 'food_distribution'
      AND meal_service_id IS NOT NULL
      AND station_id IS NOT NULL
      AND event_id IS NULL
    )
    OR (
      assignment_type = 'identity_verify'
      AND meal_service_id IS NULL
      AND station_id IS NULL
      AND event_id IS NULL
    )
  )
);

CREATE INDEX volunteer_assignments_volunteer_idx ON volunteer_assignments (volunteer_id, edition_id, revoked_at);
CREATE INDEX volunteer_assignments_event_idx ON volunteer_assignments (event_id, starts_at);
CREATE INDEX volunteer_assignments_meal_idx ON volunteer_assignments (meal_service_id, starts_at);
CREATE INDEX volunteer_assignments_edition_idx ON volunteer_assignments (edition_id);
CREATE INDEX volunteer_assignments_station_idx ON volunteer_assignments (station_id);
CREATE INDEX volunteer_assignments_assigned_by_idx ON volunteer_assignments (assigned_by_user_id);

CREATE TABLE staff_invitations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email_normalized varchar(320) NOT NULL,
  role_id uuid NOT NULL REFERENCES roles (id) ON DELETE RESTRICT,
  edition_id uuid REFERENCES editions (id) ON DELETE RESTRICT,
  station_id uuid REFERENCES service_stations (id) ON DELETE RESTRICT,
  token_digest bytea NOT NULL UNIQUE,
  created_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_invitations_email_chk CHECK (btrim(email_normalized) <> ''),
  CONSTRAINT staff_invitations_digest_chk CHECK (octet_length(token_digest) > 0)
);

CREATE INDEX staff_invitations_email_idx ON staff_invitations (email_normalized, expires_at);
CREATE INDEX staff_invitations_edition_idx ON staff_invitations (edition_id, revoked_at);
CREATE INDEX staff_invitations_role_idx ON staff_invitations (role_id);
CREATE INDEX staff_invitations_station_idx ON staff_invitations (station_id);
CREATE INDEX staff_invitations_created_by_idx ON staff_invitations (created_by_user_id);

CREATE TABLE participant_qr_credentials (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  signing_key_wrapped bytea NOT NULL,
  signing_key_version smallint NOT NULL DEFAULT 1,
  credential_version smallint NOT NULL DEFAULT 1,
  issued_at timestamptz NOT NULL,
  valid_from timestamptz NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  revocation_reason varchar(80),
  replaces_credential_id uuid REFERENCES participant_qr_credentials (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qr_credentials_key_chk CHECK (
    octet_length(signing_key_wrapped) > 0
    AND signing_key_version >= 1
    AND credential_version >= 1
  )
);

CREATE UNIQUE INDEX qr_credentials_one_active_uq
  ON participant_qr_credentials (participant_id, edition_id)
  WHERE revoked_at IS NULL;
CREATE INDEX qr_credentials_participant_idx ON participant_qr_credentials (participant_id, edition_id, revoked_at);
CREATE INDEX qr_credentials_replaces_idx ON participant_qr_credentials (replaces_credential_id);
CREATE INDEX qr_credentials_edition_idx ON participant_qr_credentials (edition_id);
CREATE INDEX qr_credentials_revoked_by_idx ON participant_qr_credentials (revoked_by_user_id);

CREATE TABLE scan_attempts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  client_event_id uuid NOT NULL,
  volunteer_assignment_id uuid REFERENCES volunteer_assignments (id) ON DELETE RESTRICT,
  scanner_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  credential_id uuid REFERENCES participant_qr_credentials (id) ON DELETE RESTRICT,
  participant_id uuid REFERENCES participants (id) ON DELETE RESTRICT,
  entry_channel varchar(16) NOT NULL,
  purpose varchar(24) NOT NULL,
  result varchar(32) NOT NULL,
  presented_token_digest bytea,
  manual_reference_digest bytea,
  client_scanned_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  processed_at timestamptz,
  sync_state varchar(20) NOT NULL DEFAULT 'online',
  client_signature bytea,
  request_fingerprint bytea,
  failure_code varchar(60),
  CONSTRAINT scan_attempts_client_event_uq UNIQUE (scanner_user_id, client_event_id),
  CONSTRAINT scan_attempts_channel_chk CHECK (entry_channel IN ('qr', 'manual')),
  CONSTRAINT scan_attempts_purpose_chk CHECK (purpose IN ('identity_verify', 'food_redemption')),
  CONSTRAINT scan_attempts_result_chk CHECK (
    result IN (
      'valid', 'redeemed', 'already_redeemed', 'invalid', 'revoked', 'expired',
      'ineligible', 'not_entitled', 'service_not_open', 'denied', 'unavailable'
    )
  ),
  CONSTRAINT scan_attempts_online_chk CHECK (sync_state = 'online' AND client_signature IS NULL),
  CONSTRAINT scan_attempts_digest_chk CHECK (
    (presented_token_digest IS NULL OR octet_length(presented_token_digest) > 0)
    AND (manual_reference_digest IS NULL OR octet_length(manual_reference_digest) > 0)
    AND (request_fingerprint IS NULL OR octet_length(request_fingerprint) > 0)
  )
);

COMMENT ON COLUMN scan_attempts.sync_state IS
  'Reserved name. MVP accepts only online; this is not an offline sync mode.';
COMMENT ON COLUMN scan_attempts.client_signature IS
  'Reserved name. MVP leaves this null; offline signatures are not accepted.';

CREATE INDEX scan_attempts_scanner_idx ON scan_attempts (scanner_user_id, received_at DESC);
CREATE INDEX scan_attempts_assignment_idx ON scan_attempts (volunteer_assignment_id, received_at DESC);
CREATE INDEX scan_attempts_credential_idx ON scan_attempts (credential_id, received_at DESC);
CREATE INDEX scan_attempts_sync_idx ON scan_attempts (sync_state, received_at);
CREATE INDEX scan_attempts_participant_idx ON scan_attempts (participant_id);

CREATE TABLE food_entitlements (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  meal_service_id uuid NOT NULL REFERENCES meal_services (id) ON DELETE RESTRICT,
  participant_id uuid NOT NULL REFERENCES participants (id) ON DELETE RESTRICT,
  registration_id uuid REFERENCES participant_registrations (id) ON DELETE RESTRICT,
  unit_number smallint NOT NULL DEFAULT 1,
  status varchar(20) NOT NULL,
  issued_at timestamptz NOT NULL,
  issued_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  revoked_at timestamptz,
  revoked_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  revocation_reason varchar(80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT food_entitlements_unit_chk CHECK (unit_number = 1),
  CONSTRAINT food_entitlements_status_chk CHECK (status IN ('active', 'revoked', 'expired'))
);

CREATE UNIQUE INDEX food_entitlements_one_active_uq
  ON food_entitlements (meal_service_id, participant_id)
  WHERE status = 'active';
CREATE INDEX food_entitlements_participant_idx ON food_entitlements (participant_id, status);
CREATE INDEX food_entitlements_service_idx ON food_entitlements (meal_service_id, status);
CREATE INDEX food_entitlements_registration_idx ON food_entitlements (registration_id);
CREATE INDEX food_entitlements_issued_by_idx ON food_entitlements (issued_by_user_id);
CREATE INDEX food_entitlements_revoked_by_idx ON food_entitlements (revoked_by_user_id);

CREATE TABLE food_redemptions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  entitlement_id uuid NOT NULL UNIQUE REFERENCES food_entitlements (id) ON DELETE RESTRICT,
  scan_attempt_id uuid REFERENCES scan_attempts (id) ON DELETE RESTRICT,
  redeemed_by_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  volunteer_assignment_id uuid NOT NULL REFERENCES volunteer_assignments (id) ON DELETE RESTRICT,
  station_id uuid NOT NULL REFERENCES service_stations (id) ON DELETE RESTRICT,
  redeemed_at timestamptz NOT NULL,
  idempotency_key uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX food_redemptions_scan_attempt_uq
  ON food_redemptions (scan_attempt_id)
  WHERE scan_attempt_id IS NOT NULL;
CREATE INDEX food_redemptions_actor_idx ON food_redemptions (redeemed_by_user_id, redeemed_at DESC);
CREATE INDEX food_redemptions_assignment_idx ON food_redemptions (volunteer_assignment_id, redeemed_at DESC);
CREATE INDEX food_redemptions_station_idx ON food_redemptions (station_id, redeemed_at DESC);
CREATE INDEX food_redemptions_redeemed_at_idx ON food_redemptions (redeemed_at);

CREATE TABLE paper_redemption_reconciliations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  meal_service_id uuid NOT NULL REFERENCES meal_services (id) ON DELETE RESTRICT,
  station_id uuid REFERENCES service_stations (id) ON DELETE RESTRICT,
  paper_reference varchar(80) NOT NULL,
  participant_id uuid REFERENCES participants (id) ON DELETE RESTRICT,
  reference_snapshot varchar(120) NOT NULL,
  volunteer_user_id uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  outage_declared_by_user_id uuid NOT NULL,
  outage_declared_at timestamptz NOT NULL,
  distributed_at timestamptz NOT NULL,
  reason_code varchar(60) NOT NULL,
  reconciliation_status varchar(24) NOT NULL,
  reconciled_by_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  reconciled_at timestamptz,
  redemption_id uuid REFERENCES food_redemptions (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paper_reconcile_service_reference_key UNIQUE (meal_service_id, paper_reference),
  CONSTRAINT paper_reconcile_outage_actor_fk
    FOREIGN KEY (outage_declared_by_user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT paper_reconcile_station_service_fk
    FOREIGN KEY (station_id, meal_service_id) REFERENCES service_stations (id, meal_service_id) ON DELETE RESTRICT,
  CONSTRAINT paper_reconcile_reference_chk CHECK (btrim(paper_reference) <> '' AND btrim(reference_snapshot) <> ''),
  CONSTRAINT paper_reconcile_reason_chk CHECK (reason_code IN ('outage', 'mistaken_redemption')),
  CONSTRAINT paper_reconcile_status_chk CHECK (
    reconciliation_status IN ('pending', 'matched', 'duplicate_conflict', 'unresolved')
  )
);

CREATE UNIQUE INDEX paper_reconcile_redemption_uq
  ON paper_redemption_reconciliations (redemption_id)
  WHERE redemption_id IS NOT NULL;
CREATE INDEX paper_reconcile_status_idx ON paper_redemption_reconciliations (meal_service_id, reconciliation_status);
CREATE INDEX paper_reconcile_participant_idx ON paper_redemption_reconciliations (participant_id, distributed_at);
CREATE INDEX paper_reconcile_station_idx ON paper_redemption_reconciliations (station_id);
CREATE INDEX paper_reconcile_volunteer_idx ON paper_redemption_reconciliations (volunteer_user_id);
CREATE INDEX paper_reconcile_outage_actor_idx ON paper_redemption_reconciliations (outage_declared_by_user_id);
CREATE INDEX paper_reconcile_reconciled_by_idx ON paper_redemption_reconciliations (reconciled_by_user_id);

CREATE TABLE contact_messages (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  contact_reference varchar(40) NOT NULL UNIQUE,
  name varchar(200) NOT NULL,
  email varchar(320) NOT NULL,
  phone varchar(32),
  preferred_contact_mode varchar(40) NOT NULL,
  subject varchar(200) NOT NULL,
  message text NOT NULL,
  received_at timestamptz NOT NULL,
  status varchar(24) NOT NULL,
  CONSTRAINT contact_messages_text_chk CHECK (
    btrim(contact_reference) <> ''
    AND btrim(name) <> ''
    AND btrim(email) <> ''
    AND btrim(preferred_contact_mode) <> ''
    AND btrim(subject) <> ''
    AND btrim(message) <> ''
  ),
  CONSTRAINT contact_messages_status_chk CHECK (status = 'received')
);

CREATE INDEX contact_messages_received_idx ON contact_messages (received_at);
CREATE INDEX contact_messages_email_idx ON contact_messages (email);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  occurred_at timestamptz NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  actor_role_key varchar(60),
  action varchar(100) NOT NULL,
  resource_type varchar(80) NOT NULL,
  resource_id uuid,
  edition_id uuid REFERENCES editions (id) ON DELETE SET NULL,
  outcome varchar(24) NOT NULL,
  reason_code varchar(80),
  request_id varchar(100),
  source_ip inet,
  user_agent_summary varchar(300),
  change_summary jsonb,
  CONSTRAINT audit_logs_text_chk CHECK (btrim(action) <> '' AND btrim(resource_type) <> ''),
  CONSTRAINT audit_logs_outcome_chk CHECK (outcome IN ('success', 'denied', 'failure'))
);

CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, occurred_at DESC);
CREATE INDEX audit_logs_resource_idx ON audit_logs (resource_type, resource_id, occurred_at DESC);
CREATE INDEX audit_logs_edition_idx ON audit_logs (edition_id, occurred_at DESC);
CREATE INDEX audit_logs_action_idx ON audit_logs (action, occurred_at DESC);

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  scope varchar(80) NOT NULL,
  actor_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  idempotency_key varchar(200) NOT NULL,
  request_fingerprint bytea NOT NULL,
  response_status smallint NOT NULL,
  response_body_redacted jsonb NOT NULL,
  resource_type varchar(80),
  resource_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT idempotency_records_text_chk CHECK (btrim(scope) <> '' AND btrim(idempotency_key) <> ''),
  CONSTRAINT idempotency_records_fingerprint_chk CHECK (octet_length(request_fingerprint) > 0),
  CONSTRAINT idempotency_records_status_chk CHECK (response_status BETWEEN 100 AND 599)
);

CREATE UNIQUE INDEX idempotency_actor_key_uq
  ON idempotency_records (scope, actor_user_id, idempotency_key)
  WHERE actor_user_id IS NOT NULL;
CREATE UNIQUE INDEX idempotency_guest_key_uq
  ON idempotency_records (scope, idempotency_key)
  WHERE actor_user_id IS NULL;
CREATE INDEX idempotency_expires_idx ON idempotency_records (expires_at);
CREATE INDEX idempotency_actor_idx ON idempotency_records (actor_user_id);

CREATE TABLE system_bootstrap_state (
  bootstrap_key varchar(80) PRIMARY KEY,
  allowlisted_google_subject varchar(255) NOT NULL,
  consumed_at timestamptz,
  consumed_by_user_id uuid REFERENCES users (id) ON DELETE RESTRICT,
  audit_log_id uuid REFERENCES audit_logs (id) ON DELETE RESTRICT,
  CONSTRAINT bootstrap_state_text_chk CHECK (
    btrim(bootstrap_key) <> '' AND btrim(allowlisted_google_subject) <> ''
  )
);

CREATE INDEX bootstrap_consumed_by_idx ON system_bootstrap_state (consumed_by_user_id);
CREATE INDEX bootstrap_audit_idx ON system_bootstrap_state (audit_log_id);

CREATE FUNCTION sangam_reject_update_and_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  RAISE EXCEPTION '% rows cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

CREATE FUNCTION sangam_reject_delete()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$fn$;

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER approval_history_append_only
  BEFORE UPDATE OR DELETE ON registration_approval_history
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER approval_history_no_truncate
  BEFORE TRUNCATE ON registration_approval_history
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER food_redemptions_no_delete
  BEFORE DELETE ON food_redemptions
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER food_redemptions_no_update
  BEFORE UPDATE ON food_redemptions
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER food_redemptions_no_truncate
  BEFORE TRUNCATE ON food_redemptions
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_update_and_delete();

CREATE TRIGGER scan_attempts_no_truncate
  BEFORE TRUNCATE ON scan_attempts
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER consent_records_no_truncate
  BEFORE TRUNCATE ON consent_records
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER qr_credentials_no_truncate
  BEFORE TRUNCATE ON participant_qr_credentials
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER paper_reconcile_no_truncate
  BEFORE TRUNCATE ON paper_redemption_reconciliations
  FOR EACH STATEMENT EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER scan_attempts_no_delete
  BEFORE DELETE ON scan_attempts
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER consent_records_no_delete
  BEFORE DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER qr_credentials_no_delete
  BEFORE DELETE ON participant_qr_credentials
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();

CREATE TRIGGER paper_reconcile_no_delete
  BEFORE DELETE ON paper_redemption_reconciliations
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();

CREATE FUNCTION sangam_editions_status_forward_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status IN ('active', 'closed') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'closed' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'edition status cannot move from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE TRIGGER editions_status_forward_only
  BEFORE UPDATE OF status ON editions
  FOR EACH ROW EXECUTE FUNCTION sangam_editions_status_forward_only();

CREATE FUNCTION sangam_meal_status_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status IN ('open', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'open' AND NEW.status IN ('closed', 'cancelled') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'meal service status cannot move from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE TRIGGER meal_services_status_lifecycle
  BEFORE UPDATE OF status ON meal_services
  FOR EACH ROW EXECUTE FUNCTION sangam_meal_status_lifecycle();

CREATE FUNCTION sangam_event_registration_same_edition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  event_edition uuid;
  registration_edition uuid;
BEGIN
  SELECT edition_id INTO event_edition FROM events WHERE id = NEW.event_id;
  SELECT edition_id INTO registration_edition
  FROM participant_registrations
  WHERE id = NEW.participant_registration_id;
  IF event_edition IS DISTINCT FROM registration_edition THEN
    RAISE EXCEPTION 'event and registration must belong to the same edition'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER event_registrations_same_edition
  BEFORE INSERT OR UPDATE ON event_registrations
  FOR EACH ROW EXECUTE FUNCTION sangam_event_registration_same_edition();

CREATE FUNCTION sangam_food_redemption_station_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  assignment_service uuid;
  station_service uuid;
BEGIN
  SELECT meal_service_id INTO assignment_service
  FROM volunteer_assignments
  WHERE id = NEW.volunteer_assignment_id;
  SELECT meal_service_id INTO station_service
  FROM service_stations
  WHERE id = NEW.station_id;
  IF assignment_service IS NULL OR station_service IS DISTINCT FROM assignment_service THEN
    RAISE EXCEPTION 'redemption station must belong to the assignment meal service'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER food_redemptions_station_guard
  BEFORE INSERT ON food_redemptions
  FOR EACH ROW EXECUTE FUNCTION sangam_food_redemption_station_guard();

CREATE FUNCTION sangam_qr_credential_immutable_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.signing_key_wrapped IS DISTINCT FROM OLD.signing_key_wrapped
    OR NEW.signing_key_version IS DISTINCT FROM OLD.signing_key_version
    OR NEW.participant_id IS DISTINCT FROM OLD.participant_id
    OR NEW.edition_id IS DISTINCT FROM OLD.edition_id
    OR NEW.credential_version IS DISTINCT FROM OLD.credential_version
    OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
    OR NEW.valid_from IS DISTINCT FROM OLD.valid_from
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.replaces_credential_id IS DISTINCT FROM OLD.replaces_credential_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'qr credential identity and signing key are immutable'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER qr_credentials_immutable_key
  BEFORE UPDATE ON participant_qr_credentials
  FOR EACH ROW EXECUTE FUNCTION sangam_qr_credential_immutable_key();

CREATE FUNCTION sangam_consent_history_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at
    AND (OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL)
  THEN
    RAISE EXCEPTION 'consent withdrawal cannot be rewritten'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.registration_id IS DISTINCT FROM OLD.registration_id
    OR NEW.participant_id IS DISTINCT FROM OLD.participant_id
    OR NEW.consent_type_id IS DISTINCT FROM OLD.consent_type_id
    OR NEW.choice IS DISTINCT FROM OLD.choice
    OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
    OR NEW.captured_by_user_id IS DISTINCT FROM OLD.captured_by_user_id
    OR NEW.capture_channel IS DISTINCT FROM OLD.capture_channel
    OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
    OR NEW.id IS DISTINCT FROM OLD.id
  THEN
    RAISE EXCEPTION 'consent history cannot be overwritten'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER consent_records_history_guard
  BEFORE UPDATE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION sangam_consent_history_guard();

CREATE FUNCTION sangam_bootstrap_single_use()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.bootstrap_key IS DISTINCT FROM OLD.bootstrap_key THEN
    RAISE EXCEPTION 'bootstrap key cannot change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'bootstrap was already consumed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER bootstrap_state_single_use
  BEFORE UPDATE ON system_bootstrap_state
  FOR EACH ROW EXECUTE FUNCTION sangam_bootstrap_single_use();

CREATE TRIGGER bootstrap_state_no_delete
  BEFORE DELETE ON system_bootstrap_state
  FOR EACH ROW EXECUTE FUNCTION sangam_reject_delete();
