import { z } from 'zod';
import { REGISTRATION_TYPES } from './registration-types.js';

const DISABILITY_CATEGORIES = [
  'locomotor',
  'visual',
  'hearing-speech',
  'intellectual-developmental',
  'multiple',
  'other',
] as const;

export const ACCESSIBILITY_NEEDS = [
  'wheelchair-access',
  'sign-language-interpreter',
  'screen-reader-material',
  'accessible-accommodation',
  'escort-required',
  'dietary-needs',
] as const;

const text = (max: number) => z.string().trim().min(1).max(max);

const phone = z
  .string()
  .trim()
  .max(32)
  .regex(/^[+0-9()\-\s]+$/)
  .refine((value) => {
    const digits = value.replace(/\D/g, '').length;
    return digits >= 10 && digits <= 15;
  });

const uniqueList = <T extends string>(items: z.ZodType<T>, max: number) =>
  z
    .array(items)
    .max(max)
    .refine((list) => new Set(list).size === list.length, { message: 'Remove duplicate entries.' });

/** `RegistrationPayload` from Frontend/lib/api.ts. Every level rejects unknown fields. */
export const websiteRegistrationSchema = z
  .object({
    registrationType: z.enum(REGISTRATION_TYPES),
    personal: z
      .object({
        fullName: text(200),
        email: z.string().trim().max(320).pipe(z.email()),
        phone,
        institution: text(200),
        city: text(120),
        gender: text(40).optional(),
        age: z.number().int().min(0).max(150),
      })
      .strict(),
    disability: z
      .object({
        category: z.enum(DISABILITY_CATEGORIES),
        categoryOther: text(500).optional(),
        udidNumber: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9\-/ ]{4,40}$/)
          .optional(),
        assistiveDevices: text(500).optional(),
      })
      .strict()
      .optional(),
    accessibility: z
      .object({
        needs: uniqueList(z.enum(ACCESSIBILITY_NEEDS), ACCESSIBILITY_NEEDS.length),
        notes: text(2000).optional(),
      })
      .strict(),
    events: uniqueList(z.string().regex(/^[a-z0-9-]{1,80}$/), 20),
    team: z
      .object({
        name: text(160),
        members: z
          .array(
            z
              .object({
                name: text(200),
                age: z.number().int().min(0).max(150).nullable(),
                disabilityCategory: z.union([z.enum(DISABILITY_CATEGORIES), z.literal('')]),
              })
              .strict(),
          )
          .min(1)
          .max(30),
      })
      .strict()
      .optional(),
    accompanying: text(200).optional(),
    emergencyContact: z
      .object({
        name: text(200),
        relation: text(100),
        phone,
      })
      .strict(),
    food: z
      .object({
        preference: z.enum(['veg', 'non-veg', 'jain', 'other']),
        other: text(500).optional(),
      })
      .strict()
      .optional(),
    consent: z
      .object({
        informationAccurate: z.boolean(),
        medicalFitness: z.boolean(),
        mediaConsent: z.boolean(),
        dataProcessing: z.boolean(),
      })
      .strict(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.disability?.category === 'other' && !body.disability.categoryOther) {
      ctx.addIssue({ code: 'custom', path: ['disability', 'categoryOther'], message: 'Describe the disability category.' });
    }
    if (body.food?.preference === 'other' && !body.food.other) {
      ctx.addIssue({ code: 'custom', path: ['food', 'other'], message: 'Describe the food preference.' });
    }
    if (!body.consent.informationAccurate) {
      ctx.addIssue({ code: 'custom', path: ['consent', 'informationAccurate'], message: 'Confirm the information is accurate.' });
    }
    if (!body.consent.dataProcessing) {
      ctx.addIssue({ code: 'custom', path: ['consent', 'dataProcessing'], message: 'Agree to the use of your data.' });
    }
    const type = body.registrationType;
    // Mirrors the website form: athletes give disability details, pick events, and confirm fitness.
    if (type === 'individual' || type === 'team') {
      if (!body.disability) {
        ctx.addIssue({ code: 'custom', path: ['disability'], message: 'Choose a disability category.' });
      }
      if (body.events.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['events'], message: 'Choose at least one event.' });
      }
      if (!body.consent.medicalFitness) {
        ctx.addIssue({ code: 'custom', path: ['consent', 'medicalFitness'], message: 'Confirm medical fitness.' });
      }
    }
    if ((type === 'escort' || type === 'volunteer') && body.events.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['events'], message: 'Escorts and volunteers do not choose events.' });
    }
    if (type === 'team' && !body.team) {
      ctx.addIssue({ code: 'custom', path: ['team'], message: 'Enter the team name and members.' });
    }
    if (type !== 'team' && body.team) {
      ctx.addIssue({ code: 'custom', path: ['team'], message: 'Team details are only for team registrations.' });
    }
    if (type === 'escort' && !body.accompanying) {
      ctx.addIssue({ code: 'custom', path: ['accompanying'], message: 'Enter the participant you will accompany.' });
    }
    if (type !== 'escort' && body.accompanying) {
      ctx.addIssue({ code: 'custom', path: ['accompanying'], message: 'Only escorts name a participant.' });
    }
  });

export type WebsiteRegistration = z.infer<typeof websiteRegistrationSchema>;
