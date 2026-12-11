import { z } from 'zod';

const keySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits, and hyphens.');

const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const notesSchema = z.string().trim().min(1).max(500).nullable();
const versionSchema = z.number().int().min(1).max(1_000_000);
const institutionSchema = z.string().trim().min(1).max(200);
const sideNameSchema = z.string().trim().min(1).max(200);

export const createVenueBodySchema = z
  .object({
    editionId: z.uuid(),
    venueKey: keySchema,
    displayName: z.string().trim().min(1).max(160),
    kind: z.enum(['venue', 'court']),
    parentVenueId: z.uuid().nullable().optional(),
    notes: notesSchema.optional(),
  })
  .strict()
  .superRefine((body, context) => {
    const parent = body.parentVenueId ?? null;
    if (body.kind === 'court' && !parent) {
      context.addIssue({ code: 'custom', path: ['parentVenueId'], message: 'A court belongs to a venue.' });
    }
    if (body.kind === 'venue' && parent) {
      context.addIssue({ code: 'custom', path: ['parentVenueId'], message: 'A venue has no parent.' });
    }
  });

export const venueParamsSchema = z.object({ venueId: z.uuid() }).strict();

export const updateVenueBodySchema = z
  .object({
    status: z.enum(['active', 'disabled']),
    expectedStatus: z.enum(['active', 'disabled']),
  })
  .strict();

export const eventParamsSchema = z.object({ eventId: z.uuid() }).strict();
export const scheduleParamsSchema = z.object({ scheduleId: z.uuid() }).strict();
export const fixtureParamsSchema = z.object({ fixtureId: z.uuid() }).strict();
export const editionParamsSchema = z.object({ editionId: z.uuid() }).strict();

export const createScheduleBodySchema = z
  .object({
    scheduleKey: keySchema,
    title: z.string().trim().min(1).max(160),
    startsAt: timestamp,
    endsAt: timestamp,
    venueId: z.uuid().nullable().optional(),
    notes: notesSchema.optional(),
    status: z.enum(['draft', 'published']).optional(),
  })
  .strict()
  .refine((body) => body.startsAt < body.endsAt, { path: ['endsAt'], message: 'endsAt must be after startsAt.' });

export const updateScheduleBodySchema = z
  .object({
    expectedVersion: versionSchema,
    status: z.enum(['draft', 'published', 'cancelled']).optional(),
    title: z.string().trim().min(1).max(160).optional(),
    startsAt: timestamp.optional(),
    endsAt: timestamp.optional(),
    venueId: z.uuid().nullable().optional(),
    notes: notesSchema.optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.status !== undefined ||
      body.title !== undefined ||
      body.startsAt !== undefined ||
      body.endsAt !== undefined ||
      body.venueId !== undefined ||
      body.notes !== undefined,
    { path: ['expectedVersion'], message: 'Send a field to change.' },
  );

export const createFixtureBodySchema = z
  .object({
    fixtureKey: keySchema,
    roundLabel: z.string().trim().min(1).max(80),
    matchNumber: z.number().int().min(1).max(999),
    sideAName: sideNameSchema,
    sideBName: sideNameSchema,
    sideAInstitution: institutionSchema,
    sideBInstitution: institutionSchema,
    scheduleId: z.uuid().nullable().optional(),
    venueId: z.uuid().nullable().optional(),
    startsAt: timestamp.nullable().optional(),
  })
  .strict();

export const recordResultBodySchema = z
  .object({
    expectedVersion: versionSchema,
    scoreA: z.number().int().min(0).max(9999),
    scoreB: z.number().int().min(0).max(9999),
    finalize: z.boolean(),
  })
  .strict();

export const cancelFixtureBodySchema = z
  .object({
    expectedVersion: versionSchema,
    status: z.literal('cancelled'),
  })
  .strict();

export const listQuerySchema = z.object({ eventId: z.uuid().optional() }).strict();

export const leaderboardEventParamsSchema = z.object({ editionId: z.uuid(), eventId: z.uuid() }).strict();

export const leaderboardSportParamsSchema = z
  .object({
    editionId: z.uuid(),
    sportKey: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[a-z0-9][a-z0-9-]*$/),
  })
  .strict();

export type CreateVenueBody = z.infer<typeof createVenueBodySchema>;
export type UpdateVenueBody = z.infer<typeof updateVenueBodySchema>;
export type VenueParams = z.infer<typeof venueParamsSchema>;
export type EventParams = z.infer<typeof eventParamsSchema>;
export type ScheduleParams = z.infer<typeof scheduleParamsSchema>;
export type FixtureParams = z.infer<typeof fixtureParamsSchema>;
export type EditionParams = z.infer<typeof editionParamsSchema>;
export type CreateScheduleBody = z.infer<typeof createScheduleBodySchema>;
export type UpdateScheduleBody = z.infer<typeof updateScheduleBodySchema>;
export type CreateFixtureBody = z.infer<typeof createFixtureBodySchema>;
export type RecordResultBody = z.infer<typeof recordResultBodySchema>;
export type CancelFixtureBody = z.infer<typeof cancelFixtureBodySchema>;
export type ListQuery = z.infer<typeof listQuerySchema>;
export type LeaderboardEventParams = z.infer<typeof leaderboardEventParamsSchema>;
export type LeaderboardSportParams = z.infer<typeof leaderboardSportParamsSchema>;
