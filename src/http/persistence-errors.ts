import { DatabaseNotConfiguredError } from '../database/database.service.js';
import { IdempotencyKeyReusedError } from '../idempotency/idempotent.js';
import { ApiProblem, unavailable } from './api-problem.js';

/** Runs a repository transaction and maps infrastructure failures to API problems. */
export async function inTransaction<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DatabaseNotConfiguredError) throw unavailable();
    if (error instanceof IdempotencyKeyReusedError) {
      throw new ApiProblem(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency key reused',
        'This request key was already used for a different request.',
      );
    }
    throw error;
  }
}
