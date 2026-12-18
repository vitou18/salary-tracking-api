# Salary Tracking API

REST API for the Salary Tracking app. Node.js + Express running on **Cloudflare Workers**, talking to **Supabase Cloud (PostgreSQL only)** through **Cloudflare Hyperdrive**. Accounts, sessions and password resets are handled by this API itself — there is no Supabase Auth.

See [PLAN.md](PLAN.md) for scope, database design, the API contract and the module-by-module delivery plan.

---

## Run it locally in under 10 minutes

### 1. Prerequisites

- **Node.js 20 or newer** (`node -v`). Wrangler is pinned to 4.172.0, the last release that accepts Node 22.17; 4.173+ need 22.19.
- **pnpm 9** — pinned by `packageManager`. Enable it once with `corepack enable` (an admin terminal on Windows). If you cannot, prefix every command with `corepack`: `corepack pnpm install`.
- **A PostgreSQL database.** A Supabase Cloud project on the free plan, or a Postgres on your own machine.

### 2. Install

```bash
pnpm install
```

`postinstall` runs `wrangler types`, which writes `worker-configuration.d.ts` from `wrangler.toml`. That file is generated, git-ignored, and needed before `pnpm typecheck` will pass. Re-run `pnpm types` after any change to `wrangler.toml`.

### 3. Configure

```bash
cp .dev.vars.example .dev.vars
cp .env.example .env
```

| Value                                                                     | What it is                                                                                                                                                       |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.dev.vars` | The database local requests hit, connecting as the restricted `salary_app` role — the same role production uses, so row-level security is exercised locally too. |
| `DATABASE_URL` in `.env`                                                  | The same database as its **owner**. Migrations create tables, grants and RLS policies, which `salary_app` is not allowed to do.                                  |
| `SESSION_COOKIE_SECRET` in `.dev.vars`                                    | Any 32+ characters: `openssl rand -base64 32`.                                                                                                                   |
| `SMTP_*` in `.dev.vars`                                                   | Your own mail server, for password-reset mail. Leave all five empty and reset links are logged instead of sent.                                                  |

For Supabase, use the **session-mode pooler** string (Project Settings → Database → Connection pooling, port 5432), not the direct host: on the free plan the direct host is IPv6-only and Hyperdrive cannot reach it.

Setting up the `salary_app` role, Hyperdrive and the mail domain is a one-time job per environment — [docs/setup/infrastructure.md](docs/setup/infrastructure.md) is the checklist.

`.dev.vars` and `.env` are git-ignored. Never commit them.

### 4. Create the schema

On a brand-new Supabase project, one command does all of it — extensions, the
`salary_app` role, every migration, and a check that row-level security really
is protecting the data:

```bash
pnpm db:provision -- --owner "postgresql://postgres.<REF>:<PW>@<HOST>:5432/postgres" \
                     --seed --write-dev-vars
```

On a database that is already provisioned:

```bash
pnpm db:migrate     # applies drizzle/migrations as the owner from .env
pnpm db:seed        # optional: demo user with a month of spending (dev only)
```

### 5. Run

```bash
pnpm dev
curl http://localhost:8787/health
```

```json
{
  "data": {
    "status": "ok",
    "database": "ok",
    "environment": "development",
    "databaseLatencyMs": 12,
    "time": "2026-12-17T02:29:08.311Z"
  }
}
```

That response means Express, Hyperdrive and postgres.js are all working together on the Workers runtime. A 503 with `"database": "error"` means the Worker is fine but Postgres is not reachable — check the connection string in `.dev.vars`.

> `wrangler dev` prints the port it actually chose, which is not always 8787 — a
> port already in use silently becomes the next free one.

### The daily job

Cron Triggers do not fire by themselves locally. To run the daily job — creating
due monthly repeats, sweeping expired sessions — fire its handler by hand while
`pnpm dev` is running:

```bash
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=15+0+*+*+*"
```

It is safe to run as often as you like; see
[docs/api/expenses.md](docs/api/expenses.md) section 5 for why. The
`/cdn-cgi/local/explorer/api/local/scheduled` endpoint answers 200 without
running anything, so use the one above.

## Commands

| Command                                    | What it does                                                |
| ------------------------------------------ | ----------------------------------------------------------- |
| `pnpm dev`                                 | Run the Worker locally on port 8787                         |
| `pnpm types`                               | Regenerate `worker-configuration.d.ts` from `wrangler.toml` |
| `pnpm typecheck`                           | `tsc --noEmit`                                              |
| `pnpm lint` / `pnpm lint:fix`              | ESLint                                                      |
| `pnpm format` / `pnpm format:check`        | Prettier                                                    |
| `pnpm test`                                | Vitest, inside the Workers runtime, as `development`        |
| `pnpm test:release`                        | The same Worker as `staging` — the deployed shape           |
| `pnpm test:all`                            | Both suites                                                 |
| `pnpm db:provision`                        | Bootstrap, migrate and verify a fresh Supabase project      |
| `pnpm db:generate`                         | Generate a SQL migration from the Drizzle schema            |
| `pnpm db:migrate`                          | Apply pending migrations                                    |
| `pnpm db:seed`                             | Seed dev data                                               |
| `pnpm docs:openapi`                        | Build the Swagger/Redoc site from the Zod schemas           |
| `pnpm docs:guide`                          | Join the module guides into one Markdown + Word document    |
| `pnpm docs:pack`                           | Both — the v1.0 docs pack                                   |
| `pnpm deploy:staging` / `pnpm deploy:prod` | `wrangler deploy`                                           |

## Layout

```
drizzle/
  bootstrap/   one-time owner-only SQL (the salary_app role)
  schema/      table definitions in TypeScript
  migrations/  generated SQL, one file per change
src/
  app.ts       Express app: helmet, cors, rate limit, routes
  worker.ts    Workers entry: httpServerHandler(app) + scheduled()
  config/      environment binding validation (Zod)
  lib/         db, password hashing, mailer, logger, errors, money, dates
  middleware/  context, body, auth, CSRF, validate, error handler
  modules/     one folder per feature: routes · controller · service · schema
  shims/       replacements for packages that do not run on Workers
  docs/        OpenAPI spec built from the module schemas
  jobs/        Cron Trigger handlers
scripts/     dev launcher and other tooling
tests/       integration tests, one file per module
docs/
  api/         one guide per module for the UI team, plus .http test calls
  setup/       infrastructure, CI, monitoring, the security review, runtime measurements
  site/        generated openapi.json, Swagger UI and Redoc (not in git)
```

### API docs for the UI team

One guide per module, written to be read without asking us anything
(PLAN section 8). Each has a companion `.http` file for the VS Code REST
Client, and [CHANGELOG.md](CHANGELOG.md) records what changed.

| Module            | Guide                                            | Test calls                                           |
| ----------------- | ------------------------------------------------ | ---------------------------------------------------- |
| Auth and accounts | [docs/api/auth.md](docs/api/auth.md)             | [docs/api/auth.http](docs/api/auth.http)             |
| Income            | [docs/api/income.md](docs/api/income.md)         | [docs/api/income.http](docs/api/income.http)         |
| Categories        | [docs/api/categories.md](docs/api/categories.md) | [docs/api/categories.http](docs/api/categories.http) |
| Spending          | [docs/api/expenses.md](docs/api/expenses.md)     | [docs/api/expenses.http](docs/api/expenses.http)     |
| Dashboard         | [docs/api/dashboard.md](docs/api/dashboard.md)   | [docs/api/dashboard.http](docs/api/dashboard.http)   |
| Reports           | [docs/api/reports.md](docs/api/reports.md)       | [docs/api/reports.http](docs/api/reports.http)       |
| Alerts            | [docs/api/alerts.md](docs/api/alerts.md)         | [docs/api/alerts.http](docs/api/alerts.http)         |
| Profile           | [docs/api/profile.md](docs/api/profile.md)       | [docs/api/profile.http](docs/api/profile.http)       |

### Running it

| Guide                                                                    | What it covers                                                                      |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [docs/setup/infrastructure.md](docs/setup/infrastructure.md)             | The `salary_app` role, Hyperdrive and the mail domain, per environment              |
| [docs/setup/ci.md](docs/setup/ci.md)                                     | The three workflows and what gates a deploy                                         |
| [docs/setup/monitoring.md](docs/setup/monitoring.md)                     | Workers Logs, the dashboard metrics, the `/health` probe, and what is _not_ watched |
| [docs/setup/security-review.md](docs/setup/security-review.md)           | The v1.0 OWASP review, `pnpm audit`, secrets scan, and the findings                 |
| [docs/setup/runtime-measurements.md](docs/setup/runtime-measurements.md) | What PBKDF2 and SMTP actually cost on the Workers runtime                           |

### Module layout

- **routes** — URL and middleware only
- **controller** — reads the request, calls the service, sends the response
- **service** — business rules and SQL; never touches Express objects
- **schema** — Zod schemas for input and output, reused for the OpenAPI docs

## Conventions that matter

- Money is `numeric(14,2)` in Postgres and a **string** in JSON (`"12.50"`). Never a JavaScript float.
- Every amount carries its currency (`USD` or `KHR`). Totals, limits and alerts are per currency and never added across currencies.
- "Today" and "this month" are worked out in the **user's** timezone.
- Every query runs inside `withUser(sql, userId, fn)`, which opens a transaction and sets `app.user_id` so row-level security applies.
- The session lives in one `HttpOnly; Secure; SameSite=Strict` cookie. No token is ever returned in a response body.
- Passwords are PBKDF2-SHA256 with a secret pepper HMAC'd in first. The pepper never reaches Postgres, so a stolen database cannot be attacked offline. The iteration count and pepper id travel inside each stored hash, so both can be changed without locking anyone out.
- Import `z` from `src/lib/zod.ts`, not from `zod`, so `.openapi()` is available and the docs stay generated from the same schemas.

## Running on Workers

Two things the runtime forces, both worth knowing before you add code:

- **No I/O or randomness in global scope.** `createApp()` runs at module load, so anything needing a binding is built on the first request instead — see `configured()` in [src/app.ts](src/app.ts).
- **A database client cannot be shared between requests.** Workers refuses I/O started by another request, so `req.ctx.db()` opens one client per request and closes it with `waitUntil` afterwards. Hyperdrive keeps the pool warm, so this is cheap.

`iconv-lite` is aliased to [src/shims/iconv-lite.ts](src/shims/iconv-lite.ts) in `wrangler.toml`. Importing Express 4 eagerly loads `body-parser` → `raw-body` → `iconv-lite`, which fails under the Workers CJS interop and stops the Worker from starting. The API parses JSON itself in [src/middleware/body.ts](src/middleware/body.ts), so body-parser is never on a live path.

## Secrets

Local values live in `.dev.vars`. For staging and production:

```bash
wrangler secret put SESSION_COOKIE_SECRET --env staging
wrangler secret put SMTP_PASSWORD --env staging
```

The database connection string is never a Worker secret — it lives only in the Hyperdrive config.
