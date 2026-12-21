import { z } from 'zod';
import { REGISTRATION_TYPES } from './registration-types.js';

const typeSwitches = z
  .object(Object.fromEntries(REGISTRATION_TYPES.map((type) => [type, z.boolean().optional()])) as {
    [K in (typeof REGISTRATION_TYPES)[number]]: z.ZodOptional<z.ZodBoolean>;
  })
  .strict();

/** Either `all` (Open all / Close all) or `types` with one or more switches, not both. */
export const updateRegistrationAccessBodySchema = z
  .object({
    all: z.boolean().optional(),
    types: typeSwitches.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const switches = body.types ? Object.values(body.types).filter((value) => value !== undefined).length : 0;
    if (body.all === undefined && switches === 0) {
      ctx.addIssue({ code: 'custom', path: ['types'], message: 'Send all, or at least one registration type.' });
    }
    if (body.all !== undefined && body.types !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['all'], message: 'Send either all or types, not both.' });
    }
  });

export type UpdateRegistrationAccessBody = z.infer<typeof updateRegistrationAccessBodySchema>;
