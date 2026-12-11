/** Win 3, draw 1, loss 0. Ranking uses these totals; names only order exact ties. */
export const WIN_POINTS = 3;
export const DRAW_POINTS = 1;

export const PUBLIC_EVENT_STATUSES = ['published', 'closed'] as const;
export const COMPETITION_LIST_LIMIT = 500;

export interface StandingTotals {
  institutionKey: string;
  institutionName: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  scoreFor: number;
  scoreAgainst: number;
}

export interface RankedStanding extends StandingTotals {
  rank: number;
  scoreDifference: number;
}

export interface ScoredFixture {
  fixtureKey: string;
  finalizedAt: Date;
  sideAKey: string;
  sideAName: string;
  sideBKey: string;
  sideBName: string;
  scoreA: number;
  scoreB: number;
}

export type MatchOutcome = 'side_a' | 'side_b' | 'draw';

export function institutionKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function institutionName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

function displayPreference(name: string): number {
  return name.toLowerCase() === name ? 1 : 0;
}

export function outcomeOf(scoreA: number, scoreB: number): MatchOutcome {
  if (scoreA > scoreB) return 'side_a';
  if (scoreB > scoreA) return 'side_b';
  return 'draw';
}

export function scoreDifference(row: StandingTotals): number {
  return row.scoreFor - row.scoreAgainst;
}

/** Same points and the same sporting tie-breakers. Institution name is not part of the tie. */
export function sameSportingRecord(left: StandingTotals, right: StandingTotals): boolean {
  return (
    left.points === right.points &&
    scoreDifference(left) === scoreDifference(right) &&
    left.scoreFor === right.scoreFor &&
    left.wins === right.wins
  );
}

/**
 * Points, score difference, score for, wins, then institution name and key.
 * Name and key make the list order deterministic when the sporting record ties.
 */
export function compareStandings(left: StandingTotals, right: StandingTotals): number {
  if (right.points !== left.points) return right.points - left.points;
  const difference = scoreDifference(right) - scoreDifference(left);
  if (difference !== 0) return difference;
  if (right.scoreFor !== left.scoreFor) return right.scoreFor - left.scoreFor;
  if (right.wins !== left.wins) return right.wins - left.wins;
  const name = left.institutionName.localeCompare(right.institutionName, 'en');
  if (name !== 0) return name;
  return left.institutionKey.localeCompare(right.institutionKey, 'en');
}

/** Competition rank: a tie shares a rank and the next rank skips. */
export function rankStandings(rows: readonly StandingTotals[]): RankedStanding[] {
  const ordered = [...rows].sort(compareStandings);
  let rank = 1;
  return ordered.map((row, index) => {
    const previous = ordered[index - 1];
    if (index > 0 && previous && !sameSportingRecord(previous, row)) rank = index + 1;
    return { ...row, rank, scoreDifference: scoreDifference(row) };
  });
}

export function standingsFromMatches(matches: readonly ScoredFixture[]): StandingTotals[] {
  const ordered = [...matches].sort((left, right) => {
    const time = left.finalizedAt.getTime() - right.finalizedAt.getTime();
    if (time !== 0) return time;
    return left.fixtureKey.localeCompare(right.fixtureKey, 'en');
  });
  const table = new Map<string, StandingTotals>();
  const touch = (key: string, name: string): StandingTotals => {
    const existing = table.get(key);
    if (existing) return existing;
    const created: StandingTotals = {
      institutionKey: key,
      institutionName: name,
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      scoreFor: 0,
      scoreAgainst: 0,
    };
    table.set(key, created);
    return created;
  };
  for (const match of ordered) {
    const sideA = touch(match.sideAKey, match.sideAName);
    const sideB = touch(match.sideBKey, match.sideBName);
    sideA.played += 1;
    sideB.played += 1;
    sideA.scoreFor += match.scoreA;
    sideA.scoreAgainst += match.scoreB;
    sideB.scoreFor += match.scoreB;
    sideB.scoreAgainst += match.scoreA;
    const outcome = outcomeOf(match.scoreA, match.scoreB);
    if (outcome === 'side_a') {
      sideA.wins += 1;
      sideA.points += WIN_POINTS;
      sideB.losses += 1;
    } else if (outcome === 'side_b') {
      sideB.wins += 1;
      sideB.points += WIN_POINTS;
      sideA.losses += 1;
    } else {
      sideA.draws += 1;
      sideB.draws += 1;
      sideA.points += DRAW_POINTS;
      sideB.points += DRAW_POINTS;
    }
  }
  return [...table.values()];
}

/** Sum per-event rows that share an institution key. A capitalized display name wins over an all-lowercase one. */
export function combineStandings(rows: readonly StandingTotals[]): StandingTotals[] {
  const ordered = [...rows].sort((left, right) => {
    const key = left.institutionKey.localeCompare(right.institutionKey, 'en');
    if (key !== 0) return key;
    const preference = displayPreference(left.institutionName) - displayPreference(right.institutionName);
    if (preference !== 0) return preference;
    return left.institutionName.localeCompare(right.institutionName, 'en');
  });
  const table = new Map<string, StandingTotals>();
  for (const row of ordered) {
    const existing = table.get(row.institutionKey);
    if (!existing) {
      table.set(row.institutionKey, { ...row });
      continue;
    }
    existing.played += row.played;
    existing.wins += row.wins;
    existing.draws += row.draws;
    existing.losses += row.losses;
    existing.points += row.points;
    existing.scoreFor += row.scoreFor;
    existing.scoreAgainst += row.scoreAgainst;
  }
  return [...table.values()];
}

export function compareSchedules(left: { startsAt: Date; scheduleKey: string }, right: { startsAt: Date; scheduleKey: string }): number {
  const time = left.startsAt.getTime() - right.startsAt.getTime();
  if (time !== 0) return time;
  return left.scheduleKey.localeCompare(right.scheduleKey, 'en');
}

export function compareFixtures(
  left: { startsAt: Date | null; matchNumber: number; fixtureKey: string },
  right: { startsAt: Date | null; matchNumber: number; fixtureKey: string },
): number {
  if (left.startsAt === null && right.startsAt !== null) return 1;
  if (left.startsAt !== null && right.startsAt === null) return -1;
  if (left.startsAt && right.startsAt) {
    const time = left.startsAt.getTime() - right.startsAt.getTime();
    if (time !== 0) return time;
  }
  if (left.matchNumber !== right.matchNumber) return left.matchNumber - right.matchNumber;
  return left.fixtureKey.localeCompare(right.fixtureKey, 'en');
}
