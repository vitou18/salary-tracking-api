# Salary Tracking API

REST API for the Salary Tracking app. Node.js + Express running on **Cloudflare
Workers**, talking to **Supabase Cloud (PostgreSQL only)** through **Cloudflare
Hyperdrive**. Accounts, sessions and password resets are handled by this API
itself — there is no Supabase Auth.

See [PLAN.md](PLAN.md) for scope, database design, the API contract and the
module-by-module delivery plan.

---

## Run it locally in under 10 minutes

### 1. Prerequisites

- **Node.js 20 or newer** (`node -v`)
- **pnpm 9** — this repo pins it with `packageManager`. Enable it once with
  `corepack enable` (needs an admin terminal on Windows). If you cannot enable
  it, prefix every command with `corepack`, e.g. `corepack pnpm install`.
- A **Supabase Cloud** project to use as a plain Postgres server (the free plan
  is enough). You only need its connection string.

### 2. Install

```bash
pnpm install
```

### 3. Configure

```bash
cp .dev.vars.example .dev.vars
cp .env.example .env
```

Fill both in:

| Value                   | Where to find it                                                                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection string       | Supabase → Project Settings → Database → **Connection pooling**, _Session mode_ (port 5432). Hyperdrive needs this one, not the direct host — the direct host is IPv6-only on the free plan. |
| `SESSION_COOKIE_SECRET` | `openssl rand -base64 32`                                                                                                                                                                    |
| `SMTP_*`                | Your own mail server; only needed for password-reset emails.                                                                                                                                 |

`.dev.vars` and `.env` are git-ignored. Never commit them.

### 4. Create the schema

```bash
pnpm db:migrate     # applies drizzle/migrations to the database in .env
pnpm db:seed        # optional: demo user + a month of spending (dev only)
```

### 5. Run

```bash
pnpm dev            # wrangler dev, http://localhost:8787
curl http://localhost:8787/health
```

A healthy response means Express, Hyperdrive and Postgres are all working:

```json
{ "data": { "status": "ok", "database": "ok" } }
```

---

## Commands

| Command                                    | What it does                                         |
| ------------------------------------------ | ---------------------------------------------------- |
| `pnpm dev`                                 | Run the Worker locally with `wrangler dev`           |
| `pnpm typecheck`                           | `tsc --noEmit`                                       |
| `pnpm lint` / `pnpm lint:fix`              | ESLint                                               |
| `pnpm format` / `pnpm format:check`        | Prettier                                             |
| `pnpm test`                                | Vitest, inside the Workers runtime                   |
| `pnpm db:generate`                         | Generate a new SQL migration from the Drizzle schema |
| `pnpm db:migrate`                          | Apply pending migrations                             |
| `pnpm db:seed`                             | Seed dev data                                        |
| `pnpm docs:openapi`                        | Write `docs/openapi.json` from the Zod schemas       |
| `pnpm deploy:staging` / `pnpm deploy:prod` | `wrangler deploy`                                    |

## Layout

```
drizzle/     schema (TypeScript) · migrations (generated SQL) · seed
src/
  app.ts       Express app: helmet, cors, rate limit, routes
  worker.ts    Workers entry: httpServerHandler(app) + scheduled()
  config/      environment binding validation (Zod)
  lib/         db, password hashing, mailer, logger, errors, money, dates
  middleware/  auth, CSRF, validate, error handler, request id
  modules/     one folder per feature: routes · controller · service · schema
  docs/        OpenAPI spec built from the module schemas
  jobs/        Cron Trigger handlers
tests/       integration tests, one file per module
docs/        generated openapi.json and the API guide
```

- **routes** — URL and middleware only
- **controller** — reads the request, calls the service, sends the response
- **service** — business rules and SQL; never touches Express objects
- **schema** — Zod schemas for input and output, reused for the OpenAPI docs

## Conventions that matter

- Money is `numeric(14,2)` in Postgres and a **string** in JSON (`"12.50"`).
  Never a JavaScript float.
- Every amount carries its currency (`USD` or `KHR`). Totals, limits and alerts
  are per currency and are never added across currencies.
- "Today" and "this month" are worked out in the **user's** timezone.
- Every query runs inside `withUser(userId, fn)`, which opens a transaction and
  sets `app.user_id` so row-level security applies.
- The session lives in one `HttpOnly; Secure; SameSite=Strict` cookie. No tokens
  are ever returned in a response body.

## Secrets

Local values live in `.dev.vars`. For staging and production:

```bash
wrangler secret put SESSION_COOKIE_SECRET --env staging
wrangler secret put SMTP_PASSWORD --env staging
```

The database connection string is never a Worker secret — it lives only in the
Hyperdrive config.
