import { describe, expect, it } from 'vitest';
import { CORS_ALLOWED_HEADERS, CORS_EXPOSED_HEADERS, corsOptions } from './http-app.js';

describe('corsOptions', () => {
  it('sends no CORS policy when no origin is listed', () => {
    expect(corsOptions([])).toBeNull();
  });

  it('allows only the listed origins, with credentials', () => {
    const options = corsOptions(['http://localhost:3000', 'https://sangam.example']);
    expect(options).toMatchObject({
      origin: ['http://localhost:3000', 'https://sangam.example'],
      credentials: true,
    });
    expect(options?.allowedHeaders).toEqual([...CORS_ALLOWED_HEADERS]);
    expect(CORS_ALLOWED_HEADERS).toEqual(
      expect.arrayContaining(['Content-Type', 'Authorization', 'Idempotency-Key', 'X-CSRF-Token', 'X-Bootstrap-Token']),
    );
    expect(options?.exposedHeaders).toEqual([...CORS_EXPOSED_HEADERS]);
    expect(CORS_EXPOSED_HEADERS).toEqual(expect.arrayContaining(['X-Request-Id', 'Retry-After']));
  });
});
