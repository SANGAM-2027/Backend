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

## Authentication

Google is the only credential. Athletes sign in with `POST /api/v1/auth/google` and a Google ID token. Leave `GOOGLE_CLIENT_ID` empty locally: the API then checks HS256 tokens signed with `AUTH_DEV_ID_TOKEN_SECRET` and does not call Google. Production requires `GOOGLE_CLIENT_ID` and rejects that dev secret.

The first administrator is claimed once with `POST /api/v1/auth/bootstrap`, header `X-Bootstrap-Token`, and a Google `sub` that matches `BOOTSTRAP_ALLOWLISTED_GOOGLE_SUBJECT` while the database still holds the seed placeholder. Staff (`organizer`) and scanners (`volunteer`) sign in with the same Google route plus the one-time invitation token an administrator provisioned. There is no password login.

Sessions are `HttpOnly` cookies (`sangam_session`). Refresh and logout send the `sangam_csrf` cookie back in `X-CSRF-Token`. `GET /api/v1/auth/me` returns the signed-in account. Auth routes return 503 when `DATABASE_URL` is unset.

## Edition setup, registration, and eligibility

The launch sequence, with full contracts in `Documentation/API_SPECIFICATION.md`:

1. The administrator creates the edition: `POST /api/v1/admin/editions` (`Idempotency-Key` UUID required). The eight website events are attached as drafts.
2. The administrator invites an organizer for that edition: `POST /api/v1/organizer/invitations` with `role: "organizer"`. The organizer signs in with the returned token.
3. The organizer publishes events (`PATCH /api/v1/organizer/events/{eventId}` with `status` and `expectedStatus`), then opens registration (`PATCH /api/v1/organizer/editions/{editionId}` with `status: "active"`, both window bounds, and `version`). `GET /api/v1/organizer/editions/{editionId}` shows current state.
4. Athletes register through the website: `POST /registrations`. Each registration type is accepted only while the administrator has it open (see Registration access); by default only `individual` is. Each person starts with pending eligibility, no Sangam ID, and no meal entitlement. A team registration also creates a participant and a pending eligibility row for every roster member, linked through `teams` and `team_members`.
5. The administrator marks each person eligible: `POST /api/v1/organizer/registrations/{registrationId}/participants/{participantId}/eligibility-decisions`. The first `eligible` decision assigns the next sequential Sangam ID for the edition's year: `SGM-2026-0001`, `SGM-2026-0002`, and so on. QR credentials are not issued yet (`qrCredentialStatus: "not_issued"`).
6. The organizer invites volunteers with `role: "volunteer"`.

Administrators cannot open registration, publish events, or invite volunteers. Organizers cannot create editions, invite organizers, or mark participants eligible; organizers and volunteers get `403` on the eligibility route.

Migration `0004` adds the Sangam ID counter and the administrator-only `eligibility.decide` permission. Run `npm run migrate` before using these routes against PostgreSQL.

## Announcements

The website's marquee bar reads `GET /api/v1/announcements/active` (public, no session): switched-on announcements whose `expiresAt` is unset or in the future, newest first, at most 10. Administrators (`system.manage`) manage them:

- `GET /api/v1/admin/announcements`: the newest 100, each with `status` `active`, `inactive`, or `expired`.
- `POST /api/v1/admin/announcements`: `message` (one line, trimmed, 1–280 characters), optional `isActive` (default `true`) and `expiresAt` (future, with offset).
- `PATCH /api/v1/admin/announcements/{announcementId}`: any of `message`, `isActive`, `expiresAt` (`null` clears it).
- `DELETE /api/v1/admin/announcements/{announcementId}`: `204`.

Writes need `X-CSRF-Token` and are audited without the message text. Migration `0007` creates the `announcements` table.

## Registration access

Each website registration type (`individual`, `team`, `escort`, `official`, `volunteer`) has an open/closed switch per edition. With no switch saved, only `individual` is open. A submission is accepted only when public registration is enabled, one edition is inside its registration window, and the type is open; otherwise `POST /registrations` returns `422` before anything is stored.

- `GET /api/v1/registration-access` (public, no session): `state` (`open`, `closed`, or `unavailable`), the window bounds, and `open` for each type, by the same rules as `POST /registrations`.
- `GET /api/v1/admin/editions/{editionId}/registration-access` (`system.manage`): each type's `isOpen` and `isDefault`, plus `windowOpen` and `publicRegistrationEnabled`.
- `PATCH /api/v1/admin/editions/{editionId}/registration-access` (`system.manage`, `X-CSRF-Token`): either `{ "all": true }` / `{ "all": false }` to open or close every type, or `{ "types": { "team": true, "official": false } }`. Audited as `registration_access.updated`.

Migration `0008` creates the `registration_type_access` table.

## Database integration test

`npm run test:db` runs every Phase 4A and 4B repository (eligibility listing, QR credentials, meal services, entitlements, volunteers, scanner) against the PostgreSQL in `Backend/.env` (it is skipped when `DATABASE_URL` is unset). All writes, including migration `0004` when it is not applied yet, run in transactions that are rolled back, and the test checks the row counts afterwards. The cross-connection counter test runs only once `0004` has been applied.

## Environment

Besides the variables in `.env.example`:

| Variable | Default | Purpose |
|---|---|---|
| `INVITATION_TTL_SECONDS` | `604800` (7 days) | Staff invitation lifetime, 3600–2592000 |
| `PUBLIC_REGISTRATION_ENABLED` | `true`, but `false` when `NODE_ENV=production` | Turns on persistence for `POST /registrations`. Keep it off in production until the consent wording is approved. |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:5173`, but none when `NODE_ENV=production` | Exact origins allowed to call the API cross-origin with credentials. Production entries must be `https://`. |
| `TRUST_PROXY_HOPS` | `0` | Trusted reverse proxies; set `1` behind the website proxy so per-IP limits see the client address. |
| `RATE_LIMIT_*` | see `.env.example` | Registration and scanner quotas; API spec section 17. |

## Scripts

| Command | Purpose |
|---|---|
| `npm run start:dev` | Watch mode |
| `npm run build` / `npm run start:prod` | Compile to `dist/` and run it |
| `npm run typecheck` | Type-check source and tests |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:e2e` | HTTP tests (`test/**/*.e2e-spec.ts`) |
| `npm run test:db` | Repository tests against the real PostgreSQL in `Backend/.env`, rolled back (`test/**/*.db-spec.ts`) |

## Layout

```
src/
  main.ts                 bootstrap, reads PORT from validated config
  app.module.ts           wires config, database, and feature modules
  config/env.ts           Zod schema for environment variables
  database/               pg pool; DatabaseService.query(text, params)
  auth/                   Google ID tokens, sessions, bootstrap, RBAC guards, edition scope
  editions/               admin edition creation, organizer edition and event status
  registrations/          website POST /registrations, per-type registration access, Sangam ID format and reference generator
  eligibility/            administrator eligibility decisions and sequential Sangam ID assignment
  invitations/            one-time organizer and volunteer invitations
  announcements/          site-wide marquee announcements: public active list, administrator management
  idempotency/            Idempotency-Key replay store and request fingerprints
  audit/                  audit_logs writer
  http/                   problem documents, Zod pipes, website {message} errors, CORS and proxy setup
  rate-limit/             in-process fixed-window limiter and the @RateLimit route guard
  health/                 GET /health: controller -> service -> database
test/                     end-to-end HTTP tests
```
