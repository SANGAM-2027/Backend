export interface EventTemplate {
  key: string;
  sportKey: string;
  displayName: string;
  description: string;
  format: string;
  venue: string;
}

/**
 * The events attached to every new edition as drafts, in display order. Keys equal the website ids in
 * Frontend/lib/data/events.ts, and the text matches the rows seeded by migrations 0002 and 0006.
 */
export const EVENT_CATALOG: readonly EventTemplate[] = [
  {
    key: 'sprint',
    sportKey: 'athletics',
    displayName: 'Sprint',
    description: 'Track sprints with separate classes for visual impairment (B1–B3) and other disabilities.',
    format: '100 m sprint, by category',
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
    key: 'blind-chess',
    sportKey: 'chess',
    displayName: 'Blind Chess',
    description: 'Chess for players with visual impairment, played on tactile boards.',
    format: 'Individual tournament on tactile chess boards',
    venue: 'Mittal Sports Complex',
  },
  {
    key: 'cricket',
    sportKey: 'cricket',
    displayName: 'Cricket',
    description:
      'An inclusive cricket tournament where athletes with different disabilities and genders share the same squads.',
    format: 'Inter-college team tournament with mixed-gender squads',
    venue: 'IIT Delhi (venue TBA)',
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
    key: 'javelin-throw',
    sportKey: 'athletics',
    displayName: 'Javelin Throw',
    description: 'A field event with standing and seated classes, so wheelchair users can compete too.',
    format: 'Individual field event, by category',
    venue: 'IIT Delhi (venue TBA)',
  },
  {
    key: 'long-jump',
    sportKey: 'athletics',
    displayName: 'Long Jump',
    description: 'A field event with separate classes for visual impairment and other disabilities.',
    format: 'Individual field event, by category',
    venue: 'IIT Delhi (venue TBA)',
  },
  {
    key: 'shotput',
    sportKey: 'athletics',
    displayName: 'Shotput',
    description: 'A field event with standing and seated classes, so wheelchair users can compete too.',
    format: 'Individual field event, by category',
    venue: 'IIT Delhi (venue TBA)',
  },
];
