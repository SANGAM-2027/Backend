import { HttpException, Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { ApiProblem } from './api-problem.js';

/** Error body for the website compatibility routes, which read only `message`. */
export class CompatError extends HttpException {
  constructor(status: number, message: string) {
    super({ message }, status);
  }
}

@Injectable()
export class CompatBodyPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    const unknownField = result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
    throw new CompatError(
      400,
      unknownField ? 'The form sent a field that is not accepted.' : 'One or more fields need correction.',
    );
  }
}

/** Converts a service ApiProblem into the compatibility `{ message }` shape. */
export function toCompatError(error: unknown, unavailableMessage: string): unknown {
  if (!(error instanceof ApiProblem)) return error;
  const status = error.getStatus();
  return new CompatError(status, status >= 500 ? unavailableMessage : error.problem.detail);
}
