import { z } from 'zod';

export const ANNOUNCEMENT_MAX_LENGTH = 280;

const timestamp = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

/** One line of plain text: runs of whitespace, including newlines, become one space. */
const message = z
  .string()
  .max(2_000)
  .transform((value) => value.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(ANNOUNCEMENT_MAX_LENGTH)
      .regex(/^\P{Cc}*$/u),
  );

export const createAnnouncementBodySchema = z
  .object({
    message,
    isActive: z.boolean().optional(),
    expiresAt: timestamp.nullable().optional(),
  })
  .strict();

export const updateAnnouncementBodySchema = z
  .object({
    message: message.optional(),
    isActive: z.boolean().optional(),
    expiresAt: timestamp.nullable().optional(),
  })
  .strict()
  .refine((body) => body.message !== undefined || body.isActive !== undefined || body.expiresAt !== undefined, {
    path: ['body'],
    message: 'Send at least one field to change.',
  });

export const announcementParamsSchema = z.object({ announcementId: z.uuid() }).strict();

export type CreateAnnouncementBody = z.infer<typeof createAnnouncementBodySchema>;
export type UpdateAnnouncementBody = z.infer<typeof updateAnnouncementBodySchema>;
export type AnnouncementParams = z.infer<typeof announcementParamsSchema>;
