import { describe, expect, it } from 'vitest';
import { problemFromZod } from '../http/api-problem.js';
import {
  announcementParamsSchema,
  createAnnouncementBodySchema,
  updateAnnouncementBodySchema,
} from './announcements.schemas.js';

function fields(result: { success: boolean; error?: unknown }) {
  if (result.success) return [];
  return problemFromZod(result.error as Parameters<typeof problemFromZod>[0]).problem.errors.map((error) => [
    error.field,
    error.code,
  ]);
}

describe('createAnnouncementBodySchema', () => {
  it('trims the message and folds line breaks and repeated spaces into one line', () => {
    const body = createAnnouncementBodySchema.parse({ message: '  Registration closes\n\n  Friday  ' });
    expect(body).toEqual({ message: 'Registration closes Friday' });
  });

  it('accepts an optional expiry with an offset and an explicit active flag', () => {
    const body = createAnnouncementBodySchema.parse({
      message: 'Lunch moves to LHC',
      isActive: false,
      expiresAt: '2027-02-01T18:00:00+05:30',
    });
    expect(body.isActive).toBe(false);
    expect(body.expiresAt?.toISOString()).toBe('2027-02-01T12:30:00.000Z');
    expect(createAnnouncementBodySchema.parse({ message: 'x', expiresAt: null }).expiresAt).toBeNull();
  });

  it('allows exactly 280 characters after trimming and rejects 281', () => {
    expect(createAnnouncementBodySchema.safeParse({ message: ` ${'a'.repeat(280)} ` }).success).toBe(true);
    expect(fields(createAnnouncementBodySchema.safeParse({ message: 'a'.repeat(281) }))).toEqual([['message', 'OUT_OF_RANGE']]);
  });

  it('rejects blank messages, control characters, local times, and unknown fields', () => {
    expect(fields(createAnnouncementBodySchema.safeParse({ message: '   \n ' }))).toEqual([['message', 'OUT_OF_RANGE']]);
    expect(fields(createAnnouncementBodySchema.safeParse({ message: 'bell\u0007' }))).toEqual([['message', 'INVALID_FORMAT']]);
    expect(fields(createAnnouncementBodySchema.safeParse({ message: 'x', expiresAt: '2027-02-01T18:00:00' }))).toEqual([
      ['expiresAt', 'INVALID_FORMAT'],
    ]);
    expect(fields(createAnnouncementBodySchema.safeParse({ message: 'x', createdBy: 'me' }))).toEqual([['createdBy', 'UNKNOWN_FIELD']]);
    expect(fields(createAnnouncementBodySchema.safeParse({}))).toEqual([['message', 'INVALID_TYPE']]);
  });
});

describe('updateAnnouncementBodySchema', () => {
  it('accepts any one field and clears the expiry with null', () => {
    expect(updateAnnouncementBodySchema.parse({ isActive: false })).toEqual({ isActive: false });
    expect(updateAnnouncementBodySchema.parse({ expiresAt: null })).toEqual({ expiresAt: null });
    expect(updateAnnouncementBodySchema.parse({ message: ' New\ttext ' })).toEqual({ message: 'New text' });
  });

  it('rejects an empty change', () => {
    expect(fields(updateAnnouncementBodySchema.safeParse({}))).toEqual([['body', 'INVALID_FORMAT']]);
  });
});

describe('announcementParamsSchema', () => {
  it('requires a UUID', () => {
    expect(announcementParamsSchema.safeParse({ announcementId: 'abc' }).success).toBe(false);
    expect(announcementParamsSchema.safeParse({ announcementId: '0195f2a4-7d1e-7c3a-9b1f-2a6c1d9e8f00' }).success).toBe(true);
  });
});
