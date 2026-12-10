import { HttpException } from '@nestjs/common';
import type { ZodError } from 'zod';

export interface FieldProblem {
  field: string;
  code: string;
  message: string;
}

interface ProblemPayload {
  code: string;
  title: string;
  detail: string;
  errors: FieldProblem[];
  retryable: boolean;
}

export class ApiProblem extends HttpException {
  readonly problem: ProblemPayload;

  constructor(
    status: number,
    code: string,
    title: string,
    detail: string,
    errors: FieldProblem[] = [],
    retryable = false,
  ) {
    const problem = { code, title, detail, errors, retryable };
    super(problem, status);
    this.problem = problem;
  }
}

export function problemFromZod(error: ZodError): ApiProblem {
  const errors: FieldProblem[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        errors.push({
          field: key.slice(0, 80),
          code: 'UNKNOWN_FIELD',
          message: 'This field is not accepted.',
        });
      }
      continue;
    }
    const field = issue.path.length > 0 ? issue.path.map(String).join('.').slice(0, 120) : 'body';
    errors.push({ field, code: issueCode(issue.code), message: issueMessage(issue.code) });
  }
  return new ApiProblem(
    400,
    'VALIDATION_ERROR',
    'Request validation failed',
    'One or more fields need correction.',
    errors,
  );
}

function issueCode(code: string): string {
  if (code === 'invalid_type') return 'INVALID_TYPE';
  if (code === 'too_small' || code === 'too_big') return 'OUT_OF_RANGE';
  return 'INVALID_FORMAT';
}

function issueMessage(code: string): string {
  if (code === 'invalid_type') return 'Enter a valid value.';
  if (code === 'too_small' || code === 'too_big') return 'This value is outside the allowed range.';
  return 'This value is not valid.';
}

export function unauthenticated(code: 'UNAUTHENTICATED' | 'SESSION_INVALID' = 'UNAUTHENTICATED'): ApiProblem {
  if (code === 'SESSION_INVALID') {
    return new ApiProblem(401, 'SESSION_INVALID', 'Session invalid', 'Sign in again.');
  }
  return new ApiProblem(401, 'UNAUTHENTICATED', 'Authentication required', 'Sign in to continue.');
}

export function accountDisabled(): ApiProblem {
  return new ApiProblem(403, 'ACCOUNT_DISABLED', 'Account disabled', 'This account cannot sign in.');
}

export function forbidden(): ApiProblem {
  return new ApiProblem(403, 'FORBIDDEN', 'Request blocked', 'You cannot perform this action.');
}

export function unavailable(detail = 'The service is temporarily unavailable.', retryable = true): ApiProblem {
  return new ApiProblem(503, 'SERVICE_UNAVAILABLE', 'Service unavailable', detail, [], retryable);
}
