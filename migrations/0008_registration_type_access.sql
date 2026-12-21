-- Per-edition open/closed switch for each website registration type.
-- Administrators manage it under the existing system.manage permission. A type
-- with no row uses the application default: individual open, every other type
-- closed, which is how POST /registrations behaved before this table existed.
-- The edition's registration window still applies on top of these switches.

CREATE TABLE registration_type_access (
  edition_id uuid NOT NULL REFERENCES editions (id) ON DELETE RESTRICT,
  registration_type varchar(24) NOT NULL,
  is_open boolean NOT NULL,
  updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (edition_id, registration_type),
  CONSTRAINT registration_type_access_type_chk CHECK (
    registration_type IN ('individual', 'team', 'escort', 'official', 'volunteer')
  )
);

CREATE INDEX registration_type_access_updated_by_idx ON registration_type_access (updated_by_user_id);
