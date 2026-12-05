# Backend
APIs, authentication, authorization, registration logic, fixture management, results and database integration.

## Stack

NestJS 12 (ES modules, TypeScript), PostgreSQL through `pg` with parameterized SQL, Zod for input and environment validation, Vitest + Supertest for tests. Layering, validation, and testing rules are in `.cursor/rules/backend.mdc`.

## Run locally

Requires Node.js 20 or newer.

```bash
cd Backend
npm install
cp .env.example .env   # leave DATABASE_URL empty to run without a database
npm run start:dev      # http://localhost:3001
curl http://localhost:3001/health
```

`GET /health` returns `{"status":"ok","database":"not_configured"}` without a database, `"database":"up"` when `DATABASE_URL` connects, and `503` with `"database":"down"` when it does not. The server refuses to start with `NODE_ENV=production` and no `DATABASE_URL`.

## Scripts

| Command | Purpose |
|---|---|
| `npm run start:dev` | Watch mode |
| `npm run build` / `npm run start:prod` | Compile to `dist/` and run it |
| `npm run typecheck` | Type-check source and tests |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | HTTP tests (`test/**/*.e2e-spec.ts`) |

## Layout

```
src/
  main.ts                 bootstrap, reads PORT from validated config
  app.module.ts           wires config, database, and feature modules
  config/env.ts           Zod schema for environment variables
  database/               pg pool; DatabaseService.query(text, params)
  health/                 GET /health: controller -> service -> database
test/                     end-to-end HTTP tests
```
