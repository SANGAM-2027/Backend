-- Launch seed from DATABASE_SCHEMA.md section 1.1 item 12.
-- Consent rows record the text currently shown on the website. required_by_policy
-- stays false until that wording is approved. Version website-current can be
-- superseded by a later approved version without rewriting these rows.
-- allowlisted_google_subject is not a Google account. Replace it out of band
-- before bootstrap can match a real sign-in.
-- Sports are the global catalog. Events are inserted for each edition that
-- already exists. An administrator creates the edition; naming and dates are
-- still open, so this migration does not invent one.

INSERT INTO system_bootstrap_state (bootstrap_key, allowlisted_google_subject)
VALUES ('sangam-initial', 'pending-out-of-band-provisioning')
ON CONFLICT (bootstrap_key) DO NOTHING;

INSERT INTO consent_types (
  consent_key, version, display_text, purpose, required_by_policy, effective_from
) VALUES
  (
    'accuracy',
    'website-current',
    'I confirm that the information I have given is accurate.',
    'Record that the applicant confirmed the submitted information is accurate.',
    false,
    timestamptz '2026-12-10 00:00:00+00'
  ),
  (
    'medical_fitness',
    'website-current',
    'I am medically fit to take part in the events I have chosen, and I take part at my own risk.',
    'Record the applicant medical-fitness acknowledgment for the chosen events.',
    false,
    timestamptz '2026-12-10 00:00:00+00'
  ),
  (
    'data_processing',
    'website-current',
    'I agree that IIT Delhi and the Office of Accessible Education may use my data, including disability information, only to organise Sangam and provide accessibility support.',
    'Record the applicant choice about using registration data to organise Sangam and provide accessibility support.',
    false,
    timestamptz '2026-12-10 00:00:00+00'
  ),
  (
    'media',
    'website-current',
    'I agree to photos and videos of me being used in Sangam publicity.',
    'Record the applicant choice about publicity photos and videos.',
    false,
    timestamptz '2026-12-10 00:00:00+00'
  )
ON CONFLICT (consent_key, version) DO NOTHING;

INSERT INTO food_preference_types (preference_key, display_name) VALUES
  ('veg', 'Vegetarian'),
  ('non-veg', 'Non-vegetarian'),
  ('jain', 'Jain'),
  ('other', 'Other')
ON CONFLICT (preference_key) DO NOTHING;

INSERT INTO accessibility_need_types (need_key, display_name) VALUES
  ('wheelchair-access', 'Wheelchair access'),
  ('sign-language-interpreter', 'Sign-language interpreter'),
  ('screen-reader-material', 'Screen-reader friendly material'),
  ('accessible-accommodation', 'Accessible accommodation'),
  ('escort-required', 'Escort required'),
  ('dietary-needs', 'Dietary needs')
ON CONFLICT (need_key) DO NOTHING;

INSERT INTO sports (sport_key, display_name) VALUES
  ('athletics', 'Athletics'),
  ('cricket', 'Cricket'),
  ('badminton', 'Badminton'),
  ('table-tennis', 'Table Tennis'),
  ('chess', 'Chess'),
  ('basketball', 'Basketball')
ON CONFLICT (sport_key) DO NOTHING;

INSERT INTO events (
  edition_id, sport_id, event_key, display_name, description, format, venue, status
)
SELECT
  editions.id,
  sports.id,
  seed.event_key,
  seed.display_name,
  seed.description,
  seed.format,
  seed.venue,
  'draft'
FROM editions
CROSS JOIN (
  VALUES
    (
      'athletics',
      'athletics',
      'Athletics',
      'Sprints, relays and field events, with separate classes for visual impairment (B1–B3) and other disabilities.',
      '100 m sprint, 4 × 100 m relay and field events, by category',
      'IIT Delhi (venue TBA)'
    ),
    (
      'cricket',
      'cricket',
      'Cricket (Diverse Disabilities)',
      'An inclusive cricket tournament where athletes with different disabilities and genders share the same squads.',
      'Inter-college team tournament with mixed-gender squads',
      'IIT Delhi (venue TBA)'
    ),
    (
      'blind-cricket',
      'cricket',
      'Blind Cricket',
      'A crowd favourite at SANGAM, played with an audible ball.',
      'Inter-college team matches with an audible ball',
      'IIT Delhi (venue TBA)'
    ),
    (
      'badminton',
      'badminton',
      'Badminton',
      'Divisions for upper-limb, lower-limb, hearing-impaired and wheelchair athletes.',
      'Singles, in separate divisions by classification',
      'Mittal Sports Complex'
    ),
    (
      'table-tennis',
      'table-tennis',
      'Table Tennis',
      'Fast-paced table tennis with gold and silver for the top finishers.',
      'Singles knockout',
      'Mittal Sports Complex'
    ),
    (
      'chess',
      'chess',
      'Chess',
      'Individual chess, open to students with disabilities.',
      'Individual tournament',
      'Mittal Sports Complex'
    ),
    (
      'blind-chess',
      'chess',
      'Blind Chess',
      'Chess for players with visual impairment, played on tactile boards.',
      'Individual tournament on tactile chess boards',
      'Mittal Sports Complex'
    ),
    (
      'basketball',
      'basketball',
      'Basketball',
      'Inter-college basketball for students with disabilities.',
      'Inter-college team tournament',
      'IIT Delhi (venue TBA)'
    )
) AS seed (event_key, sport_key, display_name, description, format, venue)
JOIN sports ON sports.sport_key = seed.sport_key
ON CONFLICT (edition_id, event_key) DO NOTHING;
