-- Sangam IDs are SGM-<year>-<sequence>, zero-padded to 4 digits: SGM-2026-0001, SGM-2026-0002.
-- One counter row per ID year. The eligibility decision increments it in the same
-- transaction that assigns the ID, so the row lock serializes concurrent decisions
-- and a rolled-back decision does not consume a number.
CREATE TABLE sangam_id_counters (
  id_year smallint PRIMARY KEY,
  last_number integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sangam_id_counters_year_chk CHECK (id_year BETWEEN 2000 AND 9999),
  CONSTRAINT sangam_id_counters_number_chk CHECK (last_number >= 1)
);

-- Only system administrators mark participants eligible. Organizers keep
-- registration.decide for application-level and duplicate-review decisions.
INSERT INTO permissions (permission_key, description, sensitivity) VALUES
  ('eligibility.decide', 'Record per-participant eligibility decisions and assign Sangam IDs.', 'privileged')
ON CONFLICT (permission_key) DO NOTHING;

UPDATE permissions
SET description = 'Record registration and duplicate-review decisions in an assigned edition.'
WHERE permission_key = 'registration.decide';

INSERT INTO role_permissions (role_id, permission_id)
SELECT roles.id, permissions.id
FROM (
  VALUES
    ('system_administrator', 'eligibility.decide')
) AS seed (role_key, permission_key)
JOIN roles ON roles.role_key = seed.role_key
JOIN permissions ON permissions.permission_key = seed.permission_key
ON CONFLICT DO NOTHING;
