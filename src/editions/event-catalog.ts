export interface EventTemplate {
  key: string;
  sportKey: string;
  displayName: string;
  description: string;
  format: string;
  venue: string;
}

/**
 * The events attached to every new edition as drafts. Keys equal the website ids in
 * Frontend/lib/data/events.ts, and the text matches the rows seeded by migration 0002.
 */
export const EVENT_CATALOG: readonly EventTemplate[] = [
  {
    key: 'athletics',
    sportKey: 'athletics',
    displayName: 'Athletics',
    description:
      'Sprints, relays and field events, with separate classes for visual impairment (B1–B3) and other disabilities.',
    format: '100 m sprint, 4 × 100 m relay and field events, by category',
    venue: 'IIT Delhi (venue TBA)',
  },
  {
    key: 'cricket',
    sportKey: 'cricket',
    displayName: 'Cricket (Diverse Disabilities)',
    description:
      'An inclusive cricket tournament where athletes with different disabilities and genders share the same squads.',
    format: 'Inter-college team tournament with mixed-gender squads',
    venue: 'IIT Delhi (venue TBA)',
  },
  {
    key: 'blind-cricket',
    sportKey: 'cricket',
    displayName: 'Blind Cricket',
    description: 'A crowd favourite at SANGAM, played with an audible ball.',
    format: 'Inter-college team matches with an audible ball',
    venue: 'IIT Delhi (venue TBA)',
  },
  {
    key: 'badminton',
    sportKey: 'badminton',
    displayName: 'Badminton',
    description: 'Divisions for upper-limb, lower-limb, hearing-impaired and wheelchair athletes.',
    format: 'Singles, in separate divisions by classification',
    venue: 'Mittal Sports Complex',
  },
  {
    key: 'table-tennis',
    sportKey: 'table-tennis',
    displayName: 'Table Tennis',
    description: 'Fast-paced table tennis with gold and silver for the top finishers.',
    format: 'Singles knockout',
    venue: 'Mittal Sports Complex',
  },
  {
    key: 'chess',
    sportKey: 'chess',
    displayName: 'Chess',
    description: 'Individual chess, open to students with disabilities.',
    format: 'Individual tournament',
    venue: 'Mittal Sports Complex',
  },
  {
    key: 'blind-chess',
    sportKey: 'chess',
    displayName: 'Blind Chess',
    description: 'Chess for players with visual impairment, played on tactile boards.',
    format: 'Individual tournament on tactile chess boards',
    venue: 'Mittal Sports Complex',
  },
  {
    key: 'basketball',
    sportKey: 'basketball',
    displayName: 'Basketball',
    description: 'Inter-college basketball for students with disabilities.',
    format: 'Inter-college team tournament',
    venue: 'IIT Delhi (venue TBA)',
  },
];
