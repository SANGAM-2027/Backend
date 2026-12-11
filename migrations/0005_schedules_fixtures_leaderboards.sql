-- Phase 5: venues/courts, event schedules, match fixtures, and event standings.
-- Points are owned by the application (win 3, draw 1, loss 0) and rewritten
-- for the whole event inside the finalize transaction. This migration only
-- stores the recomputed totals and rejects a row that breaks that formula.

INSERT INTO permissions (permission_key, description, sensitivity) VALUES
  ('schedule.manage', 'Manage venues, courts, schedules, and fixtures for an edition.', 'normal'),
  ('result.record', 'Record and finalize match scores for an edition.', 'normal')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM (
  VALUES
    ('organizer', 'schedule.manage'),
    ('organizer', 'result.record')
) AS seed (role_key, permission_key)
JOIN roles ON roles.role_key = seed.role_key
JOIN permissions ON permissions.permission_key = seed.permission_key
ON CONFLICT DO NOTHING;

CREATE TABLE venues (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  parent_venue_id uuid,
  venue_key varchar(80) NOT NULL,
  display_name varchar(160) NOT NULL,
  kind varchar(16) NOT NULL,
  status varchar(24) NOT NULL,
  notes varchar(500),
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venues_edition_key_uq UNIQUE (edition_id, venue_key),
  CONSTRAINT venues_id_edition_key UNIQUE (id, edition_id),
  CONSTRAINT venues_kind_chk CHECK (kind IN ('venue', 'court')),
  CONSTRAINT venues_status_chk CHECK (status IN ('active', 'disabled')),
  CONSTRAINT venues_text_chk CHECK (btrim(venue_key) <> '' AND btrim(display_name) <> ''),
  CONSTRAINT venues_kind_parent_chk CHECK (
    (kind = 'venue' AND parent_venue_id IS NULL) OR (kind = 'court' AND parent_venue_id IS NOT NULL)
  ),
  CONSTRAINT venues_parent_edition_fk
    FOREIGN KEY (parent_venue_id, edition_id) REFERENCES venues (id, edition_id) ON DELETE RESTRICT
);

CREATE INDEX venues_edition_kind_idx ON venues (edition_id, kind, status);
CREATE INDEX venues_parent_idx ON venues (parent_venue_id) WHERE parent_venue_id IS NOT NULL;

CREATE TABLE event_schedules (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  venue_id uuid,
  schedule_key varchar(80) NOT NULL,
  title varchar(160) NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status varchar(24) NOT NULL,
  notes varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_schedules_edition_key_uq UNIQUE (edition_id, schedule_key),
  CONSTRAINT event_schedules_id_event_key UNIQUE (id, event_id),
  CONSTRAINT event_schedules_id_edition_key UNIQUE (id, edition_id),
  CONSTRAINT event_schedules_event_edition_fk
    FOREIGN KEY (event_id, edition_id) REFERENCES events (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT event_schedules_venue_edition_fk
    FOREIGN KEY (venue_id, edition_id) REFERENCES venues (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT event_schedules_text_chk CHECK (btrim(schedule_key) <> '' AND btrim(title) <> ''),
  CONSTRAINT event_schedules_status_chk CHECK (status IN ('draft', 'published', 'cancelled')),
  CONSTRAINT event_schedules_version_chk CHECK (version >= 1),
  CONSTRAINT event_schedules_window_chk CHECK (starts_at < ends_at)
);

CREATE INDEX event_schedules_public_idx ON event_schedules (edition_id, status, starts_at, schedule_key);
CREATE INDEX event_schedules_event_idx ON event_schedules (event_id, starts_at);

CREATE TABLE fixtures (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  schedule_id uuid,
  venue_id uuid,
  fixture_key varchar(80) NOT NULL,
  round_label varchar(80) NOT NULL,
  match_number integer NOT NULL,
  side_a_name varchar(200) NOT NULL,
  side_b_name varchar(200) NOT NULL,
  side_a_institution_key varchar(200) NOT NULL,
  side_a_institution_name varchar(200) NOT NULL,
  side_b_institution_key varchar(200) NOT NULL,
  side_b_institution_name varchar(200) NOT NULL,
  starts_at timestamptz,
  status varchar(24) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  score_a integer,
  score_b integer,
  outcome varchar(16),
  finalized_at timestamptz,
  recorded_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fixtures_edition_key_uq UNIQUE (edition_id, fixture_key),
  CONSTRAINT fixtures_round_match_uq UNIQUE (event_id, round_label, match_number),
  CONSTRAINT fixtures_event_edition_fk
    FOREIGN KEY (event_id, edition_id) REFERENCES events (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT fixtures_schedule_event_fk
    FOREIGN KEY (schedule_id, event_id) REFERENCES event_schedules (id, event_id) ON DELETE RESTRICT,
  CONSTRAINT fixtures_venue_edition_fk
    FOREIGN KEY (venue_id, edition_id) REFERENCES venues (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT fixtures_text_chk CHECK (
    btrim(fixture_key) <> ''
    AND btrim(round_label) <> ''
    AND btrim(side_a_name) <> ''
    AND btrim(side_b_name) <> ''
    AND side_a_institution_key <> ''
    AND side_b_institution_key <> ''
  ),
  CONSTRAINT fixtures_match_number_chk CHECK (match_number BETWEEN 1 AND 999),
  CONSTRAINT fixtures_version_chk CHECK (version >= 1),
  CONSTRAINT fixtures_status_chk CHECK (status IN ('scheduled', 'in_progress', 'finalized', 'cancelled')),
  CONSTRAINT fixtures_sides_chk CHECK (side_a_institution_key <> side_b_institution_key),
  CONSTRAINT fixtures_keys_normalized_chk CHECK (
    side_a_institution_key = lower(side_a_institution_key)
    AND side_b_institution_key = lower(side_b_institution_key)
    AND side_a_institution_key = btrim(side_a_institution_key)
    AND side_b_institution_key = btrim(side_b_institution_key)
  ),
  CONSTRAINT fixtures_result_chk CHECK (
    (
      status = 'scheduled'
      AND score_a IS NULL AND score_b IS NULL AND outcome IS NULL AND finalized_at IS NULL
    )
    OR (
      status = 'in_progress'
      AND score_a BETWEEN 0 AND 9999 AND score_b BETWEEN 0 AND 9999
      AND outcome IS NULL AND finalized_at IS NULL
    )
    OR (
      status = 'finalized'
      AND score_a BETWEEN 0 AND 9999 AND score_b BETWEEN 0 AND 9999
      AND finalized_at IS NOT NULL
      AND (
        (outcome = 'side_a' AND score_a > score_b)
        OR (outcome = 'side_b' AND score_b > score_a)
        OR (outcome = 'draw' AND score_a = score_b)
      )
    )
    OR (
      status = 'cancelled'
      AND outcome IS NULL AND finalized_at IS NULL
    )
  )
);

CREATE INDEX fixtures_event_status_idx ON fixtures (event_id, status, match_number);
CREATE INDEX fixtures_public_idx ON fixtures (edition_id, starts_at, match_number, fixture_key);
CREATE INDEX fixtures_finalized_event_idx ON fixtures (event_id, finalized_at, fixture_key) WHERE status = 'finalized';

CREATE TABLE event_standings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  event_id uuid NOT NULL,
  institution_key varchar(200) NOT NULL,
  institution_name varchar(200) NOT NULL,
  played integer NOT NULL,
  wins integer NOT NULL,
  draws integer NOT NULL,
  losses integer NOT NULL,
  points integer NOT NULL,
  score_for integer NOT NULL,
  score_against integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_standings_event_edition_fk
    FOREIGN KEY (event_id, edition_id) REFERENCES events (id, edition_id) ON DELETE RESTRICT,
  CONSTRAINT event_standings_event_institution_uq UNIQUE (event_id, institution_key),
  CONSTRAINT event_standings_name_chk CHECK (
    institution_key <> ''
    AND btrim(institution_name) <> ''
    AND institution_key = lower(institution_key)
    AND institution_key = btrim(institution_key)
  ),
  CONSTRAINT event_standings_totals_chk CHECK (
    played >= 0 AND wins >= 0 AND draws >= 0 AND losses >= 0
    AND points >= 0 AND score_for >= 0 AND score_against >= 0
    AND played = wins + draws + losses
    AND points = wins * 3 + draws
  )
);

CREATE INDEX event_standings_edition_idx ON event_standings (edition_id, institution_key);

CREATE FUNCTION sangam_venue_parent_kind()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.kind = 'court' AND NOT EXISTS (
    SELECT 1 FROM venues parent
    WHERE parent.id = NEW.parent_venue_id
      AND parent.edition_id = NEW.edition_id
      AND parent.kind = 'venue'
  ) THEN
    RAISE EXCEPTION 'court parent must be a venue in the same edition'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER venues_parent_kind
  BEFORE INSERT OR UPDATE OF kind, parent_venue_id, edition_id ON venues
  FOR EACH ROW EXECUTE FUNCTION sangam_venue_parent_kind();

CREATE FUNCTION sangam_schedule_status_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status IN ('published', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'published' AND NEW.status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'schedule status cannot move from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE TRIGGER event_schedules_status_lifecycle
  BEFORE UPDATE OF status ON event_schedules
  FOR EACH ROW EXECUTE FUNCTION sangam_schedule_status_lifecycle();

CREATE FUNCTION sangam_fixture_status_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'scheduled' AND NEW.status IN ('in_progress', 'finalized', 'cancelled') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'in_progress' AND NEW.status = 'finalized' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'fixture status cannot move from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$fn$;

CREATE TRIGGER fixtures_status_lifecycle
  BEFORE UPDATE OF status ON fixtures
  FOR EACH ROW EXECUTE FUNCTION sangam_fixture_status_lifecycle();
