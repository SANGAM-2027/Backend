import { randomInt } from 'node:crypto';

/** Digits and capitals without 0/O, 1/I/L, so volunteers can type references without confusion. */
export const UNAMBIGUOUS_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Four digits until a year passes 9999 IDs, then the number keeps growing. */
export const SANGAM_ID_PATTERN = /^SGM-\d{4}-(?:\d{4}|[1-9]\d{4,})$/;
export const REGISTRATION_REFERENCE_PATTERN = /^SANGAM-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

type RandomIndex = (max: number) => number;

function randomCode(length: number, pick: RandomIndex): string {
  let code = '';
  for (let index = 0; index < length; index += 1) code += UNAMBIGUOUS_ALPHABET[pick(UNAMBIGUOUS_ALPHABET.length)];
  return code;
}

/** Sequential participant ID such as SGM-2026-0001. The number comes from the per-year database counter. */
export function formatSangamId(year: number, sequence: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 9999) throw new RangeError('Sangam ID year is out of range.');
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError('Sangam ID sequence is out of range.');
  return `SGM-${year}-${String(sequence).padStart(4, '0')}`;
}

/** Non-secret support reference returned to the website, such as SANGAM-4K7QXM2P. */
export function generateRegistrationReference(pick: RandomIndex = randomInt): string {
  return `SANGAM-${randomCode(8, pick)}`;
}

/** Calendar year of `date` in an IANA time zone. */
export function yearInTimeZone(date: Date, timeZone: string): number {
  const year = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric' }).format(date);
  return Number(year);
}
