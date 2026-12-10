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

export type EligibilityParams = z.infer<typeof eligibilityParamsSchema>;
export type EligibilityDecisionBody = z.infer<typeof eligibilityDecisionBodySchema>;
