import { z } from 'zod';

/** A Sangam ID (SGM-2026-0001) or a registration reference (SANGAM-AB12CD34); case is ignored. */
const manualReference = z
  .string()
  .trim()
  .max(40)
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(/^(SGM-\d{4}-\d{4,}|SANGAM-[A-Z0-9]{8})$/, 'Enter a Sangam ID or registration reference.'));

// The token's shape is checked by the service so a damaged code is recorded as `invalid`, not rejected.
const credentialToken = z.string().min(1).max(200);

const scanFields = {
  entryChannel: z.enum(['qr', 'manual']),
  credentialToken: credentialToken.nullable().optional(),
  manualReference: manualReference.nullable().optional(),
  clientEventId: z.uuid(),
  clientScannedAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
};

function requireOneInput(
  body: { entryChannel: 'qr' | 'manual'; credentialToken?: string | null; manualReference?: string | null },
  context: z.RefinementCtx,
): void {
  const hasToken = typeof body.credentialToken === 'string';
  const hasReference = typeof body.manualReference === 'string';
  if (body.entryChannel === 'qr' && (!hasToken || hasReference)) {
    context.addIssue({ code: 'custom', path: ['credentialToken'], message: 'A QR scan sends credentialToken only.' });
  }
  if (body.entryChannel === 'manual' && (!hasReference || hasToken)) {
    context.addIssue({ code: 'custom', path: ['manualReference'], message: 'Manual entry sends manualReference only.' });
  }
}

export const verificationBodySchema = z
  .object({ ...scanFields, purpose: z.literal('identity_verify') })
  .strict()
  .superRefine(requireOneInput);

export const redemptionBodySchema = z
  .object({ ...scanFields, mealServiceId: z.uuid() })
  .strict()
  .superRefine(requireOneInput);

export type VerificationBody = z.infer<typeof verificationBodySchema>;
export type RedemptionBody = z.infer<typeof redemptionBodySchema>;
