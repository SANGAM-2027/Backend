import { z } from 'zod';

const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const limit = z.coerce.number().int().min(1).max(100).default(25);
const cursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional();

export const listVolunteersQuerySchema = z.object({ editionId: z.uuid(), limit, cursor }).strict();

export const ownAssignmentsQuerySchema = z.object({ editionId: z.uuid().optional(), limit, cursor }).strict();

export const volunteerParamsSchema = z.object({ volunteerId: z.uuid() }).strict();

export const createAssignmentBodySchema = z
  .object({
    editionId: z.uuid(),
    // event_checkin is not part of this MVP.
    assignmentType: z.enum(['identity_verify', 'food_distribution']),
    eventId: z.null().optional(),
    mealServiceId: z.uuid().nullable().optional(),
    stationId: z.uuid().nullable().optional(),
    startsAt: timestamp.nullable().optional(),
    endsAt: timestamp.nullable().optional(),
  })
  .strict()
  .superRefine((body, context) => {
    const food = body.assignmentType === 'food_distribution';
    for (const field of ['mealServiceId', 'stationId'] as const) {
      const present = body[field] !== undefined && body[field] !== null;
      if (food && !present) {
        context.addIssue({ code: 'custom', path: [field], message: 'Required for a food distribution assignment.' });
      }
      if (!food && present) {
        context.addIssue({ code: 'custom', path: [field], message: 'Identity verification assignments have no meal service or station.' });
      }
    }
    if (body.startsAt && body.endsAt && body.startsAt >= body.endsAt) {
      context.addIssue({ code: 'custom', path: ['endsAt'], message: 'endsAt must be after startsAt.' });
    }
  });

export type ListVolunteersQuery = z.infer<typeof listVolunteersQuerySchema>;
export type OwnAssignmentsQuery = z.infer<typeof ownAssignmentsQuerySchema>;
export type VolunteerParams = z.infer<typeof volunteerParamsSchema>;
export type CreateAssignmentBody = z.infer<typeof createAssignmentBodySchema>;
