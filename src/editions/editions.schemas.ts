import { z } from 'zod';

const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const createEditionBodySchema = z
  .object({
    editionKey: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/),
    displayName: z.string().trim().min(1).max(120),
    timeZone: z.string().min(1).max(64).refine(isTimeZone),
    startsAt: timestamp.nullable().optional(),
    endsAt: timestamp.nullable().optional(),
  })
  .strict()
  .refine((body) => !body.startsAt || !body.endsAt || body.startsAt <= body.endsAt, {
    path: ['endsAt'],
    message: 'endsAt must not be before startsAt.',
  });

export const updateEditionBodySchema = z
  .object({
    status: z.enum(['active', 'closed']).optional(),
    registrationOpensAt: timestamp.nullable().optional(),
    registrationClosesAt: timestamp.nullable().optional(),
    startsAt: timestamp.nullable().optional(),
    endsAt: timestamp.nullable().optional(),
    version: z.number().int().min(1).max(2_147_483_647),
  })
  .strict()
  .refine(
    (body) =>
      body.status !== undefined ||
      body.registrationOpensAt !== undefined ||
      body.registrationClosesAt !== undefined ||
      body.startsAt !== undefined ||
      body.endsAt !== undefined,
    { path: ['body'], message: 'Send at least one field to change.' },
  );

export const updateEventBodySchema = z
  .object({
    status: z.enum(['published', 'closed', 'cancelled']),
    expectedStatus: z.enum(['draft', 'published', 'closed', 'cancelled']),
  })
  .strict();

export const listPublicEventsQuerySchema = z
  .object({
    editionId: z.uuid(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  })
  .strict();

export const editionParamsSchema = z.object({ editionId: z.uuid() }).strict();
export const eventParamsSchema = z.object({ eventId: z.uuid() }).strict();

export type CreateEditionBody = z.infer<typeof createEditionBodySchema>;
export type UpdateEditionBody = z.infer<typeof updateEditionBodySchema>;
export type UpdateEventBody = z.infer<typeof updateEventBodySchema>;
export type EditionParams = z.infer<typeof editionParamsSchema>;
export type ListPublicEventsQuery = z.infer<typeof listPublicEventsQuerySchema>;
export type EventParams = z.infer<typeof eventParamsSchema>;
