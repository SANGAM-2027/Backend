import { z } from 'zod';
import { ApiProblem } from './api-problem.js';

const cursorIdSchema = z.uuid();

/** Opaque page cursor over a UUID sort key. Clients must not build or read it. */
export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

/** Returns the UUID inside a cursor, or null when no cursor was sent. Anything else is a 400. */
export function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const parsed = cursorIdSchema.safeParse(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!parsed.success) {
    throw new ApiProblem(400, 'VALIDATION_ERROR', 'Request validation failed', 'One or more fields need correction.', [
      { field: 'cursor', code: 'INVALID_FORMAT', message: 'This value is not valid.' },
    ]);
  }
  return parsed.data.toLowerCase();
}

export interface Page {
  limit: number;
  nextCursor: string | null;
  hasMore: boolean;
}

/** Splits a `limit + 1` result into one page plus the cursor for the next. */
export function paginate<T>(rows: T[], limit: number, idOf: (row: T) => string): { items: T[]; page: Page } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items.at(-1);
  return { items, page: { limit, nextCursor: hasMore && last ? encodeCursor(idOf(last)) : null, hasMore } };
}
