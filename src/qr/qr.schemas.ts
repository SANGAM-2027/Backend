import { z } from 'zod';

export const currentQrQuerySchema = z
  .object({
    participantId: z.uuid().optional(),
    editionId: z.uuid().optional(),
  })
  .strict();

export const ownSangamIdQuerySchema = z.object({ participantId: z.uuid().optional() }).strict();

export const backfillParamsSchema = z.object({ editionId: z.uuid() }).strict();

/** The backfill takes no options; any field sent is rejected as unknown. */
export const backfillBodySchema = z.object({}).strict().optional();

export type CurrentQrQuery = z.infer<typeof currentQrQuerySchema>;
export type OwnSangamIdQuery = z.infer<typeof ownSangamIdQuerySchema>;
export type BackfillParams = z.infer<typeof backfillParamsSchema>;
export type BackfillBody = z.infer<typeof backfillBodySchema>;
