import { z } from 'zod';

const ELIGIBILITY_STATUSES = ['pending', 'eligible', 'denied'] as const;

export const eligibilityParamsSchema = z
  .object({
    registrationId: z.uuid(),
    participantId: z.uuid(),
  })
  .strict();

export const eligibilityDecisionBodySchema = z
  .object({
    decision: z.enum(ELIGIBILITY_STATUSES),
    reasonCode: z
      .string()
      .regex(/^[a-z0-9_]{1,80}$/)
      .nullable()
      .optional(),
    expectedStatus: z.enum(ELIGIBILITY_STATUSES),
  })
  .strict();

export const registrationListParamsSchema = z.object({ editionId: z.uuid() }).strict();

export const registrationListQuerySchema = z
  .object({
    eligibility: z.enum(ELIGIBILITY_STATUSES).optional(),
    registrationType: z.enum(['individual', 'team', 'escort', 'official', 'volunteer']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  })
  .strict();

export type EligibilityParams = z.infer<typeof eligibilityParamsSchema>;
export type RegistrationListParams = z.infer<typeof registrationListParamsSchema>;
export type RegistrationListQuery = z.infer<typeof registrationListQuerySchema>;
export type EligibilityDecisionBody = z.infer<typeof eligibilityDecisionBodySchema>;
