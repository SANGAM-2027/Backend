import { z } from 'zod';

export const createInvitationBodySchema = z
  .object({
    email: z
      .string()
      .trim()
      .max(320)
      .pipe(z.email())
      .transform((value) => value.toLowerCase()),
    role: z.enum(['organizer', 'volunteer']),
    editionId: z.uuid(),
    stationId: z.uuid().nullable().optional(),
  })
  .strict();

export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>;
