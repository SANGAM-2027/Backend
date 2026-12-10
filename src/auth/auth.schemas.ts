import { z } from 'zod';

export const loginBodySchema = z
  .object({
    idToken: z.string().min(20).max(8192),
    invitationToken: z.string().min(20).max(200).optional(),
  })
  .strict();

export const bootstrapBodySchema = z
  .object({
    idToken: z.string().min(20).max(8192),
  })
  .strict();

export const emptyBodySchema = z.preprocess(
  (value) => (value === undefined || value === null ? {} : value),
  z.object({}).strict(),
);

export const opaqueTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/);

export type LoginBody = z.infer<typeof loginBodySchema>;
export type BootstrapBody = z.infer<typeof bootstrapBodySchema>;
