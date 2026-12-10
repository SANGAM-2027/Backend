import { describe, expect, it } from 'vitest';
import {
  formatSangamId,
  generateRegistrationReference,
  REGISTRATION_REFERENCE_PATTERN,
  SANGAM_ID_PATTERN,
  UNAMBIGUOUS_ALPHABET,
  yearInTimeZone,
} from './identifiers.js';

describe('Sangam ID', () => {
  it('formats SGM-<year>-<sequence> zero-padded to 4 digits', () => {
    expect(formatSangamId(2026, 1)).toBe('SGM-2026-0001');
    expect(formatSangamId(2026, 2)).toBe('SGM-2026-0002');
    expect(formatSangamId(2026, 42)).toBe('SGM-2026-0042');
    expect(formatSangamId(2026, 9999)).toBe('SGM-2026-9999');
    for (const sequence of [1, 2, 42, 9999]) expect(formatSangamId(2026, sequence)).toMatch(SANGAM_ID_PATTERN);
  });

  it('keeps growing past 9999 instead of wrapping', () => {
    expect(formatSangamId(2026, 10000)).toBe('SGM-2026-10000');
    expect('SGM-2026-10000').toMatch(SANGAM_ID_PATTERN);
    expect('SGM-2026-00001').not.toMatch(SANGAM_ID_PATTERN);
    expect('SGM-2026-001').not.toMatch(SANGAM_ID_PATTERN);
    expect('SGM-2026-7KQ3XM').not.toMatch(SANGAM_ID_PATTERN);
  });

  it('rejects impossible years and sequences', () => {
    expect(() => formatSangamId(26, 1)).toThrow(RangeError);
    expect(() => formatSangamId(2026, 0)).toThrow(RangeError);
    expect(() => formatSangamId(2026, 1.5)).toThrow(RangeError);
    expect(UNAMBIGUOUS_ALPHABET).not.toMatch(/[01OIL]/);
  });

  it('takes the year in the edition time zone', () => {
    const newYearInIndia = new Date('2026-12-31T19:00:00Z');
    expect(yearInTimeZone(newYearInIndia, 'Asia/Kolkata')).toBe(2027);
    expect(yearInTimeZone(newYearInIndia, 'UTC')).toBe(2026);
  });
});

describe('registration reference', () => {
  it('is a non-sequential SANGAM- support code', () => {
    const reference = generateRegistrationReference();
    expect(reference).toMatch(REGISTRATION_REFERENCE_PATTERN);
    expect(generateRegistrationReference(() => 30)).toBe('SANGAM-ZZZZZZZZ');
  });
});
