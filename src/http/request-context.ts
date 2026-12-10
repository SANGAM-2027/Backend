import type { Request } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../auth/auth.service.js';
import { ApiProblem, unauthenticated } from './api-problem.js';

export type ContextRequest = Request & { requestId?: string; authContext?: AuthContext };

const idempotencyKeySchema = z.uuid();

export function requestIdOf(request: ContextRequest): string {
  return request.requestId && /^[A-Za-z0-9_-]{8,80}$/.test(request.requestId) ? request.requestId : 'req_unknown';
}

export function requireAuthContext(request: ContextRequest): AuthContext {
  if (!request.authContext) throw unauthenticated();
  return request.authContext;
}

/** Parses the Idempotency-Key header. Returns null when absent and `required` is false. */
export function parseIdempotencyKey(raw: string | undefined, required: boolean): string | null | 'invalid' {
  if (raw === undefined || raw === '') return required ? 'invalid' : null;
  const parsed = idempotencyKeySchema.safeParse(raw);
  return parsed.success ? parsed.data.toLowerCase() : 'invalid';
}

export function requireIdempotencyKey(request: Request): string {
  const key = parseIdempotencyKey(request.header('idempotency-key'), true);
  if (key === null || key === 'invalid') {
    throw new ApiProblem(400, 'VALIDATION_ERROR', 'Request validation failed', 'One or more fields need correction.', [
      { field: 'Idempotency-Key', code: 'INVALID_FORMAT', message: 'Send a UUID Idempotency-Key header.' },
    ]);
  }
  return key;
}
