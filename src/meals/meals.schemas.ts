import { z } from 'zod';

export const MEAL_PERIODS = ['breakfast', 'lunch', 'dinner'] as const;
export const ISSUABLE_REGISTRATION_TYPES = ['individual', 'team', 'escort', 'official', 'volunteer'] as const;

const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const createMealServiceBodySchema = z
  .object({
    editionId: z.uuid(),
    serviceKey: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits, and hyphens.'),
    mealPeriod: z.enum(MEAL_PERIODS),
    serviceDate: z.iso.date(),
    startsAt: timestamp.nullable().optional(),
    endsAt: timestamp.nullable().optional(),
    locationName: z.string().trim().min(1).max(160).nullable().optional(),
    status: z.literal('draft').optional(),
  })
  .strict()
  .refine((body) => !body.startsAt || !body.endsAt || body.startsAt < body.endsAt, {
    path: ['endsAt'],
    message: 'endsAt must be after startsAt.',
  });

export const mealServiceParamsSchema = z.object({ mealServiceId: z.uuid() }).strict();

const limit = z.coerce.number().int().min(1).max(100).default(25);
const cursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional();

export const listMealServicesQuerySchema = z.object({ editionId: z.uuid(), limit, cursor }).strict();

export const listStationsQuerySchema = z.object({ limit, cursor }).strict();

/**
 * Status changes only. `expectedStatus` is the concurrency check: meal_services has no version
 * column, and every allowed transition moves forward, so a stale status cannot be reapplied.
 */
export const updateMealServiceBodySchema = z
  .object({
    status: z.enum(['open', 'closed', 'cancelled']),
    expectedStatus: z.enum(['draft', 'open', 'closed', 'cancelled']),
  })
  .strict();

export const createStationBodySchema = z
  .object({
    stationCode: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'Use letters, digits, and hyphens.'),
    displayName: z.string().trim().min(1).max(120),
  })
  .strict();

const explicitParticipant = z
  .object({
    participantId: z.uuid(),
    registrationId: z.uuid().nullable().optional(),
    // Any number is accepted here so the service can answer with QUANTITY_NOT_ALLOWED.
    quantity: z.number().int(),
  })
  .strict();

export const issueEntitlementsBodySchema = z
  .object({
    participants: z
      .array(explicitParticipant)
      .min(1)
      .max(500)
      .refine((items) => new Set(items.map((item) => item.participantId.toLowerCase())).size === items.length, {
        message: 'List each participant once.',
      })
      .optional(),
    rule: z
      .object({
        allEligible: z.literal(true),
        registrationTypes: z.array(z.enum(ISSUABLE_REGISTRATION_TYPES)).min(1).max(5).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => (body.participants === undefined) !== (body.rule === undefined), {
    message: 'Send exactly one of participants or rule.',
    path: ['participants'],
  });

export type CreateMealServiceBody = z.infer<typeof createMealServiceBodySchema>;
export type MealServiceParams = z.infer<typeof mealServiceParamsSchema>;
export type ListMealServicesQuery = z.infer<typeof listMealServicesQuerySchema>;
export type ListStationsQuery = z.infer<typeof listStationsQuerySchema>;
export type UpdateMealServiceBody = z.infer<typeof updateMealServiceBodySchema>;
export type CreateStationBody = z.infer<typeof createStationBodySchema>;
export type IssueEntitlementsBody = z.infer<typeof issueEntitlementsBodySchema>;
