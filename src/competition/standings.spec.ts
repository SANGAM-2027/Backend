import { describe, expect, it } from 'vitest';
import {
  combineStandings,
  institutionKey,
  institutionName,
  outcomeOf,
  rankStandings,
  standingsFromMatches,
  type ScoredFixture,
} from './standings.js';

function match(partial: Partial<ScoredFixture> & Pick<ScoredFixture, 'fixtureKey' | 'scoreA' | 'scoreB' | 'sideAName' | 'sideBName'>): ScoredFixture {
  return {
    finalizedAt: new Date('2026-12-20T04:00:00Z'),
    sideAKey: institutionKey(partial.sideAName),
    sideBKey: institutionKey(partial.sideBName),
    ...partial,
  };
}

describe('standings', () => {
  it('derives the outcome from the scores', () => {
    expect(outcomeOf(2, 1)).toBe('side_a');
    expect(outcomeOf(1, 2)).toBe('side_b');
    expect(outcomeOf(1, 1)).toBe('draw');
  });

  it('awards 3 for a win and 1 for a draw, keeping the first display name', () => {
    expect(institutionName('City   School')).toBe('City School');
    const rows = standingsFromMatches([
      match({ fixtureKey: 'm-2', sideAName: 'city school', sideBName: 'Hill Academy', scoreA: 0, scoreB: 0, finalizedAt: new Date('2026-12-20T06:00:00Z') }),
      match({ fixtureKey: 'm-1', sideAName: 'City School', sideBName: 'River Club', scoreA: 2, scoreB: 0, finalizedAt: new Date('2026-12-20T04:00:00Z') }),
    ]);
    const city = rows.find((row) => row.institutionKey === 'city school');
    const river = rows.find((row) => row.institutionKey === 'river club');
    expect(city).toMatchObject({ institutionName: 'City School', played: 2, wins: 1, draws: 1, losses: 0, points: 4, scoreFor: 2, scoreAgainst: 0 });
    expect(river).toMatchObject({ played: 1, wins: 0, losses: 1, points: 0, scoreFor: 0, scoreAgainst: 2 });
  });

  it('orders by points, score difference, score for, and wins, and shares a rank on a sporting tie', () => {
    const ranked = rankStandings([
      { institutionKey: 'river club', institutionName: 'River Club', played: 2, wins: 0, draws: 0, losses: 2, points: 0, scoreFor: 0, scoreAgainst: 4 },
      { institutionKey: 'hill academy', institutionName: 'Hill Academy', played: 1, wins: 1, draws: 0, losses: 0, points: 3, scoreFor: 2, scoreAgainst: 0 },
      { institutionKey: 'city school', institutionName: 'City School', played: 1, wins: 1, draws: 0, losses: 0, points: 3, scoreFor: 2, scoreAgainst: 0 },
      { institutionKey: 'north hall', institutionName: 'North Hall', played: 1, wins: 1, draws: 0, losses: 0, points: 3, scoreFor: 5, scoreAgainst: 1 },
    ]);
    expect(ranked.map((row) => [row.rank, row.institutionName, row.points, row.scoreDifference])).toEqual([
      [1, 'North Hall', 3, 4],
      [2, 'City School', 3, 2],
      [2, 'Hill Academy', 3, 2],
      [4, 'River Club', 0, -4],
    ]);
  });

  it('sums the same institution across events before ranking', () => {
    const ranked = rankStandings(
      combineStandings([
        { institutionKey: 'city school', institutionName: 'City School', played: 1, wins: 1, draws: 0, losses: 0, points: 3, scoreFor: 2, scoreAgainst: 0 },
        { institutionKey: 'city school', institutionName: 'city school', played: 1, wins: 1, draws: 0, losses: 0, points: 3, scoreFor: 1, scoreAgainst: 0 },
        { institutionKey: 'hill academy', institutionName: 'Hill Academy', played: 1, wins: 0, draws: 0, losses: 1, points: 0, scoreFor: 0, scoreAgainst: 1 },
      ]),
    );
    expect(ranked[0]).toMatchObject({ rank: 1, institutionName: 'City School', points: 6, played: 2, scoreFor: 3 });
    expect(ranked[1]).toMatchObject({ rank: 2, institutionKey: 'hill academy', points: 0 });
  });
});
