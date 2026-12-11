import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ApiProblem } from './api-problem.js';
import { decodeCursor, encodeCursor, paginate } from './cursor.js';

describe('cursor pagination', () => {
  it('round-trips a UUID cursor and rejects anything else with 400', () => {
    const id = randomUUID();
    expect(decodeCursor(encodeCursor(id))).toBe(id);
    expect(decodeCursor(undefined)).toBeNull();
    expect(() => decodeCursor(Buffer.from('1 OR 1=1').toString('base64url'))).toThrow(ApiProblem);
  });

  it('reports hasMore from the extra row and points the cursor at the last item returned', () => {
    const rows = ['a', 'b', 'c'].map((id) => ({ id }));
    expect(paginate(rows, 2, (row) => row.id)).toEqual({
      items: [{ id: 'a' }, { id: 'b' }],
      page: { limit: 2, nextCursor: encodeCursor('b'), hasMore: true },
    });
    expect(paginate(rows, 3, (row) => row.id).page).toEqual({ limit: 3, nextCursor: null, hasMore: false });
  });
});
