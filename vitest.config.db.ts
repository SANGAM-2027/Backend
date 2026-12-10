import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: './',
    include: ['test/**/*.db-spec.ts'],
    testTimeout: 60_000,
    hookTimeout: 30_000,
  },
});
