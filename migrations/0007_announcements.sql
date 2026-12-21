-- Site-wide announcements shown in the website's marquee bar.
-- Administrators manage them under the existing system.manage permission; anyone
-- can read the active ones. Messages are stored trimmed, on one line, at most 280
-- characters. A row is shown while is_active is true and expires_at is unset or
-- still in the future.

CREATE TABLE announcements (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  message varchar(280) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT announcements_message_chk CHECK (btrim(message) <> '' AND message = btrim(message))
);

CREATE INDEX announcements_active_idx ON announcements (created_at DESC) WHERE is_active;
CREATE INDEX announcements_created_by_idx ON announcements (created_by_user_id);
