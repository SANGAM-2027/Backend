export const REGISTRATION_TYPES = ['individual', 'team', 'escort', 'official', 'volunteer'] as const;

export type RegistrationType = (typeof REGISTRATION_TYPES)[number];

/** Open in an edition with no stored switch for the type. Matches the website before per-type switches existed. */
const DEFAULT_OPEN_TYPES: ReadonlySet<RegistrationType> = new Set(['individual']);

export function isRegistrationTypeOpen(type: RegistrationType, stored: boolean | null | undefined): boolean {
  return stored ?? DEFAULT_OPEN_TYPES.has(type);
}

export interface RegistrationWindow {
  registrationOpensAt: Date | null;
  registrationClosesAt: Date | null;
}

export function isWindowOpen(edition: RegistrationWindow, now: Date): boolean {
  return (
    edition.registrationOpensAt !== null &&
    edition.registrationClosesAt !== null &&
    edition.registrationOpensAt <= now &&
    now < edition.registrationClosesAt
  );
}
