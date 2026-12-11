import { describe, expect, it } from 'vitest';
import { problemFromZod } from '../http/api-problem.js';
import { createVenueBodySchema, listQuerySchema, recordResultBodySchema } from './competition.schemas.js';

describe('competition schemas', () => {
  it('rejects unknown fields on venue, result, and list inputs', () => {
    const venue = createVenueBodySchema.safeParse({
      editionId: '00000000-0000-4000-8000-000000000001',
      venueKey: 'main-ground',
      displayName: 'Main ground',
      kind: 'venue',
      note: 'extra',
    });
    const result = recordResultBodySchema.safeParse({ expectedVersion: 1, scoreA: 1, scoreB: 0, finalize: true, winner: 'a' });
    const query = listQuerySchema.safeParse({ sort: 'points' });
    expect(venue.success).toBe(false);
    expect(result.success).toBe(false);
    expect(query.success).toBe(false);
    if (!venue.success || !result.success || !query.success) {
      expect(problemFromZod(venue.error!).problem.errors).toEqual([
        { field: 'note', code: 'UNKNOWN_FIELD', message: 'This field is not accepted.' },
      ]);
      expect(problemFromZod(result.error!).problem.errors[0]).toMatchObject({ field: 'winner', code: 'UNKNOWN_FIELD' });
      expect(problemFromZod(query.error!).problem.errors[0]).toMatchObject({ field: 'sort', code: 'UNKNOWN_FIELD' });
    }
  });

  it('requires a court to name its parent venue', () => {
    const parsed = createVenueBodySchema.safeParse({
      editionId: '00000000-0000-4000-8000-000000000001',
      venueKey: 'court-1',
      displayName: 'Court 1',
      kind: 'court',
    });
    expect(parsed.success).toBe(false);
  });
});
