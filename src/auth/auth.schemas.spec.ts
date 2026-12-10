import { describe, expect, it } from 'vitest';
import { problemFromZod } from '../http/api-problem.js';
import { bootstrapBodySchema, emptyBodySchema, loginBodySchema } from './auth.schemas.js';

describe('auth body schemas', () => {
  it('rejects unknown fields without echoing their values', () => {
    const parsed = loginBodySchema.safeParse({
      idToken: 'x'.repeat(20),
      invitationToken: 'invite-token-value-0001',
      role: 'system_administrator',
      note: 'leak-marker-9f3a',
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const problem = problemFromZod(parsed.error);
    expect(problem.getStatus()).toBe(400);
    expect(problem.problem.code).toBe('VALIDATION_ERROR');
    expect(problem.problem.errors).toEqual([
      { field: 'role', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' },
      { field: 'note', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' },
    ]);
    expect(JSON.stringify(problem.problem)).not.toContain('leak-marker-9f3a');
    expect(JSON.stringify(problem.problem)).not.toContain('system_administrator');
  });

  it('rejects an unknown bootstrap field and a non-empty refresh body', () => {
    expect(bootstrapBodySchema.safeParse({ idToken: 'x'.repeat(20), extra: true }).success).toBe(false);
    expect(emptyBodySchema.safeParse({ leftover: 1 }).success).toBe(false);
    expect(emptyBodySchema.safeParse(undefined)).toEqual({ success: true, data: {} });
  });
});
