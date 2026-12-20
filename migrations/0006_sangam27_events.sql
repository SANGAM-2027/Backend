-- SANGAM 27 event list: Sprint, Blind Cricket, Blind Chess, Cricket, Chess, Badminton,
-- Table Tennis, Javelin Throw, Long Jump, Shotput. The text matches
-- src/editions/event-catalog.ts, which new editions receive.
--
-- Only editions that are not closed change; past editions keep their events.
-- Athletics is split into four events. Each new event takes the status and registration
-- window of the edition's existing athletics event, so a published athletics event becomes
-- four published events. Athletics and basketball are then cancelled, not deleted, so
-- existing event registrations, fixtures and results keep their rows.

INSERT INTO events (
  edition_id, sport_id, event_key, display_name, description, format, venue,
  registration_opens_at, registration_closes_at, status
)
SELECT
  editions.id,
  sports.id,
  seed.event_key,
  seed.display_name,
  seed.description,
  seed.format,
  seed.venue,
  athletics.registration_opens_at,
  athletics.registration_closes_at,
  COALESCE(athletics.status, 'draft')
FROM editions
CROSS JOIN (
  VALUES
    (
      'sprint',
      'Sprint',
      'Track sprints with separate classes for visual impairment (B1–B3) and other disabilities.',
      '100 m sprint, by category',
      'IIT Delhi (venue TBA)'
    ),
    (
      'javelin-throw',
      'Javelin Throw',
      'A field event with standing and seated classes, so wheelchair users can compete too.',
      'Individual field event, by category',
      'IIT Delhi (venue TBA)'
    ),
    (
      'long-jump',
      'Long Jump',
      'A field event with separate classes for visual impairment and other disabilities.',
      'Individual field event, by category',
      'IIT Delhi (venue TBA)'
    ),
    (
      'shotput',
      'Shotput',
      'A field event with standing and seated classes, so wheelchair users can compete too.',
      'Individual field event, by category',
      'IIT Delhi (venue TBA)'
    )
) AS seed (event_key, display_name, description, format, venue)
JOIN sports ON sports.sport_key = 'athletics'
LEFT JOIN events AS athletics
  ON athletics.edition_id = editions.id AND athletics.event_key = 'athletics'
WHERE editions.status <> 'closed'
ON CONFLICT (edition_id, event_key) DO NOTHING;

UPDATE events
SET display_name = 'Cricket', updated_at = now()
FROM editions
WHERE events.edition_id = editions.id
  AND editions.status <> 'closed'
  AND events.event_key = 'cricket'
  AND events.display_name = 'Cricket (Diverse Disabilities)';

UPDATE events
SET status = 'cancelled', updated_at = now()
FROM editions
WHERE events.edition_id = editions.id
  AND editions.status <> 'closed'
  AND events.event_key IN ('athletics', 'basketball')
  AND events.status <> 'cancelled';
