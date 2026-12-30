# Salary Tracking — API project plan

Repository: `salary-tracking-api` · Status: plan only, no code yet · As of 2026-12-14

The API is a REST service built with Node.js + Express, deployed to **Cloudflare Workers**, with data in **Supabase Cloud (hosted PostgreSQL only)**. The API reaches Postgres through **Cloudflare Hyperdrive** with a direct connection string, and it handles **login and accounts itself** (no Supabase Auth). It is the only part of the system that talks to the database. For each module, the API and its API docs are finished **before** the UI team builds that module.

---

## 1. Overview

Salary Tracking is a multi-user web app. Each person sets a monthly salary, logs what they spend, and sees where the money goes, with a warning when today's spending is too high. Every account sees only its own data.

The API provides:

- Register, log in, log out, sign out other devices, forgot and reset password (accounts and sessions live in this API)
- Default monthly income, or a different amount for a given month
- Spending items (name, amount, category, date, payment method, note), including items that repeat monthly
- Per-user categories with colour and optional monthly budget
- Dashboard totals: income, spent, remaining, safe amount per day, spending by category, overspend alerts
- Monthly reports: daily trend against the limit, category breakdown vs last month, past months, searchable item list, CSV export
- Alert settings: daily limit (automatic or custom), category over budget, monthly threshold (50–100%)
- USD and KHR side by side: every amount keeps its own currency; totals, limits and alerts are per currency
- Profile settings: name, default currency, language (English or Khmer), timezone, dark mode

## 2. Scope

| In scope (v1) | Out of scope (later or never) |
| --- | --- |
| Email + password register, login, logout, forgot and reset password | Google or other social login |
| One personal account per user, data fully separated | Shared or family accounts, teams, admin panel |
| Default monthly income, plus a custom amount per month | Several income sources per month, tax and payroll calculation |
| Spending: add, edit, delete, repeat monthly | Bank sync, receipt scanning, importing bank statements |
| Categories with colour and optional budget | Sub-categories, tags |
| Dashboard and monthly report data, CSV export | PDF export, multi-year analytics |
| Alerts returned to the UI (shown as a banner) | Email, SMS, Telegram or push notifications |
| USD and KHR side by side, totals per currency | Currency conversion between USD and KHR |

**Rules:** only open-source packages, no paid SDKs; hosting on Cloudflare Workers and Supabase Cloud; no Docker anywhere.

## 3. Tech stack

| Need | Choice | Licence |
| --- | --- | --- |
| Runtime | Cloudflare Workers with the `nodejs_compat` flag (Node.js 20 LTS for local tools) | — |
| Language | TypeScript 5 | Apache-2.0 |
| Web framework | Express 4, run on Workers through `httpServerHandler` (`cloudflare:node`) | MIT |
| Fallback router | Hono, only if an Express part fails on Workers | MIT |
| Database access | Cloudflare Hyperdrive binding (connection pooling at the edge) + `postgres` driver (postgres.js), direct connection string from Supabase | Unlicense |
| Typed queries and schema files | Drizzle ORM + Drizzle Kit (SQL migration files generated and committed; raw SQL through its `sql` tag when clearer) | Apache-2.0 |
| Request validation | Zod | MIT |
| API spec from the same schemas | @asteasolutions/zod-to-openapi (OpenAPI 3.1) | MIT |
| API docs page | Swagger UI (static files on Cloudflare Pages), Redoc for a printable page | Apache-2.0 / MIT |
| Accounts and passwords | Own `users` table; passwords hashed with PBKDF2-SHA256 through WebCrypto (built into Workers, no package) | — |
| Session (HttpOnly cookie only) | Own `sessions` table; one random 256-bit token in an `HttpOnly; Secure; SameSite=Strict` cookie, only its SHA-256 hash stored; cookie-parser reads it | MIT |
| Password reset email | Nodemailer over SMTP (port 465, TLS) to your own mail server, through `nodejs_compat` sockets | MIT |
| Security headers, CORS, rate limit | helmet, cors, Workers Rate Limiting binding | MIT |
| Logging | Structured console logs, viewed in Workers Logs | — |
| Monthly repeat job | Cloudflare Cron Triggers (a `scheduled()` handler in the same Worker) | — |
| CSV export | Own writer, `src/lib/csv.ts` (RFC 4180 quoting, UTF-8 BOM, CRLF, formula-injection guard) | — |
| Tests | Vitest and @cloudflare/vitest-pool-workers, driving the real Worker through `SELF.fetch` (not Supertest, which needs a Node server) | MIT |
| API guide to Word | Pandoc (Markdown → .docx) | GPL-2.0 (tool only, not shipped) |

**Database and auth**

| Need | Choice |
| --- | --- |
| Database | Supabase (hosted PostgreSQL 15), used only as a Postgres server: fresh schema, nothing to migrate from anywhere |
| Connection | Hyperdrive config per environment, pointing at the Supabase connection string; the Worker reads `env.HYPERDRIVE.connectionString` |
| Database role | A dedicated `salary_app` role with table rights only (not the owner), so row-level security still applies to it |
| Auth | Own login in this API: users, sessions and password-reset tokens are tables in the same database |
| Schema changes | Drizzle Kit generates numbered SQL files; CI applies them with `drizzle-kit migrate` (dev first, then prod); no Docker, no Supabase CLI |
| Environments | Two Supabase Cloud projects on the **free plan**: **dev** (local work and staging) and **prod** |

**Tooling:** Git, pnpm, ESLint, Prettier, Husky + lint-staged, Wrangler CLI, GitHub Actions or GitLab CI.

**What Workers changes:** no native add-ons (pure JavaScript packages only), no file system, no process that runs forever, a CPU time limit per request. Every call must finish quickly and keep no state in memory between requests.

## 4. Architecture

```mermaid
flowchart LR
  CF["Cloudflare<br/>DNS · TLS · CDN"]
  UI["Web UI<br/>Cloudflare Pages"]
  subgraph API["API · Worker + Express"]
    MW["Middleware<br/>security headers · cookie session · Zod"]
    MOD["Feature modules<br/>routes → controller → service"]
    JOB["Cron Triggers · OpenAPI docs"]
  end
  HD["Cloudflare Hyperdrive<br/>connection pool"]
  PG["Supabase Cloud<br/>PostgreSQL only · RLS per user<br/>users · sessions · app tables"]
  CF --> UI
  CF -->|/api/*| API
  UI -->|HTTPS JSON + HttpOnly cookie| MW
  MW --> MOD
  MOD -->|SQL as role salary_app| HD
  JOB --> HD
  HD -->|direct connection string| PG
```

**How a request flows**

1. The user logs in on the UI. The API looks the email up in `users`, checks the password hash, creates a row in `sessions` and sets one cookie, `st_session` (30 days, sliding), `HttpOnly; Secure; SameSite=Strict`, so JavaScript in the browser can never read it. The response body holds only the user's profile.
2. The browser sends the cookie on every call by itself. The API hashes the cookie value, finds the session, and loads the user. Sessions not used for 30 days expire; using one extends it.
3. Every request runs its SQL inside one transaction that starts with `SET LOCAL app.user_id = '<id>'`. Row-level security policies compare `user_id` with `current_setting('app.user_id')`, so Postgres only returns that user's rows, even if a service has a bug. Hyperdrive pools connections, and `SET LOCAL` ends with the transaction, so nothing leaks between requests.
4. A missing, expired or unknown session gets 401 and the UI goes to Log in. Logout deletes the session row and clears the cookie. Changing the password deletes every other session of that user.
5. Password reset: `/auth/forgot-password` stores a hashed one-time token (valid 30 minutes) and emails a link; `/auth/reset-password` checks it, sets the new hash and deletes all sessions. The response is the same whether or not the email exists.
6. CSRF protection: the UI and API share one origin (`/api/*` routed to the Worker), cookies are `SameSite=Strict`, and every request that changes data must carry the `X-Requested-With: salary-tracking` header and a matching `Origin`; anything else gets 403.

**Environments:** local (`wrangler dev` with a local Hyperdrive config pointing at the dev Supabase project), staging (staging Worker, auto-deployed from `develop`), production (production Worker from `main`, prod Supabase project). The connection string lives only in the Hyperdrive config; the session-cookie secret and SMTP password are set with `wrangler secret put`, never in the repo.

## 5. Folder structure

Organised by feature module. Each module has the same four files.

```
salary-tracking-api/
  drizzle/
    schema/            table definitions in TypeScript (one file per module)
    migrations/        generated SQL files, one per change (tables, RLS, functions)
    seed.ts            default categories, demo user for dev
  src/
    app.ts             Express app: helmet, cors, rate limit, routes
    worker.ts          Workers entry: httpServerHandler(app) + scheduled() for Cron Triggers
    config/env.ts      reads and validates environment bindings (Zod)
    lib/               db (Hyperdrive + postgres client, withUser transaction), password hashing, mailer, logger, errors, money, dates
    middleware/        auth (session cookie lookup), CSRF check, validate, error handler, request id
    modules/
      auth/            auth.routes.ts  auth.controller.ts  auth.service.ts  auth.schema.ts
      profile/
      income/
      categories/
      expenses/
      recurring/
      dashboard/
      reports/
      alerts/
    docs/openapi.ts    builds the OpenAPI spec from the module schemas
    jobs/recurring.job.ts
  tests/               integration tests per module
  docs/                generated openapi.json, API guide (Markdown and Word)
  wrangler.toml (Hyperdrive bindings)  drizzle.config.ts  .dev.vars.example  package.json
```

- **routes:** URL and middleware only
- **controller:** reads the request, calls the service, sends the response
- **service:** business rules and database calls; no Express objects
- **schema:** Zod schemas for input and output, also used for the docs

## 6. Database design (PostgreSQL on Supabase)

A fresh schema with nine tables in `public`; nothing is migrated from an older system. The API connects as the `salary_app` role, which cannot bypass row-level security. Each request runs in a transaction that sets `app.user_id`, and every policy is `user_id = current_setting('app.user_id')::uuid`.

| Table | Key columns | Notes |
| --- | --- | --- |
| users | id uuid, email citext unique, password_hash, full_name, default_currency (USD, KHR; preselected for new items), language (en, km), timezone (default Asia/Phnom_Penh), dark_mode, created_at, updated_at | Created by the API on register, together with the rows below |
| sessions | id, user_id, token_hash (SHA-256 of the cookie value), expires_at, last_seen_at, user_agent, created_at | Index (token_hash); expired rows deleted by the daily job |
| password_resets | id, user_id, token_hash, expires_at, used_at | One-time, 30 minutes |
| income_settings | user_id (PK), mode (fixed, monthly), default_usd numeric(14,2) null, default_khr numeric(14,2) null, payday smallint 1–28 | One row per user |
| monthly_incomes | id, user_id, month (date, first of month), currency (USD, KHR), amount numeric(14,2), note | Unique (user_id, month, currency); overrides that currency's default |
| categories | id, user_id, name, color, monthly_budget numeric(14,2) null, budget_currency (USD, KHR), sort_order, archived_at | Unique (user_id, lower(name)); 6 defaults copied on register |
| expenses | id, user_id, category_id, name, currency (USD, KHR), amount numeric(14,2) > 0, spent_at timestamptz, payment_method (cash, card, bank, other), note, recurring_id null, created_at, updated_at | Index (user_id, spent_at desc), (user_id, category_id) |
| recurring_expenses | id, user_id, category_id, name, currency, amount, day_of_month 1–28, payment_method, active, last_run_month | The Cron Trigger creates the expense on that day |
| alert_settings | user_id (PK), daily_limit_mode (auto, custom), daily_limit_custom_usd, daily_limit_custom_khr, notify_daily_over, notify_category_over, monthly_threshold_pct (50, 80, 90, 100) | Defaults on register |

**Rules**

- Money is `numeric(14,2)`, never float. The API sends amounts as strings (`"12.50"`).
- Every amount has a currency column (USD or KHR). Totals, limits and alerts are worked out per currency and never added across currencies.
- Time is `timestamptz`. "Today" and "this month" use the user's timezone, not the server's.
- Deleting a category that has spending archives it, so old reports keep names and colours.
- `monthly_summary(user, month)` returns income, spent, totals by category and by day; dashboard and reports reuse it.
- Every table change is a numbered SQL file generated by Drizzle Kit and applied by CI (dev first, then prod). No hand edits in the Supabase dashboard.
- Passwords: PBKDF2-SHA256 with a per-user salt; the iteration count is stored with the hash so it can be raised later. Reset and session tokens are stored only as SHA-256 hashes.

**Formulas**

- Income for a month (per currency) = `monthly_incomes` row for that month and currency, else `income_settings.default_usd` / `default_khr`
- Automatic daily limit (per currency) = month income ÷ days in month (e.g. $350 ÷ 31 = $11.29)
- Safe per day = remaining income ÷ days left including today

## 7. API contract

REST over JSON at `/api/v1`.

**Conventions**

- Auth: one HttpOnly cookie (`st_session`) set by this API; no `Authorization` header and no tokens in any response body. Requests that change data also send `X-Requested-With: salary-tracking`. On 401 the UI goes to Log in.
- Success: `{ "data": …, "meta": { "page": 1, "pageSize": 20, "total": 46 } }` (meta only on lists)
- Error: `{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": [ { "field": "amount", "issue": "must be greater than 0" } ] } }` with 400, 401, 403, 404, 409, 422, 429 or 500
- Money as `{ "amount": "12.50", "currency": "USD" }`; KHR shows no decimals; dates ISO 8601; months `YYYY-MM`
- Lists: `page`, `pageSize` (max 100), `sort`, filters as query parameters

**Endpoints**

| Module | Method and path | Purpose |
| --- | --- | --- |
| Health | GET /health | Worker and database are up |
| Auth | POST /auth/register, /auth/login, /auth/logout | Account and session; register and login set the cookie, logout deletes the session and clears it |
| Auth | GET /auth/sessions, DELETE /auth/sessions/{id} | List and sign out other devices |
| Auth | POST /auth/forgot-password, /auth/reset-password | Email reset link, set new password |
| Profile | GET /me, PATCH /me, PATCH /me/password | Name, currency, language, timezone, dark mode, password |
| Income | GET /income-settings, PUT /income-settings | Mode, default amount, payday |
| Income | GET /monthly-incomes?year=, PUT /monthly-incomes/{month}, DELETE /monthly-incomes/{month} | Per-month amounts |
| Categories | GET, POST /categories; PATCH, DELETE /categories/{id} | Categories and budgets |
| Expenses | GET /expenses?month=&categoryId=&q=&page=&sort= | List with search and filters |
| Expenses | POST /expenses; GET, PATCH, DELETE /expenses/{id} | Spending items |
| Recurring | GET, POST /recurring-expenses; PATCH, DELETE /recurring-expenses/{id} | Monthly repeats |
| Dashboard | GET /dashboard?month= | Totals, safe per day and limits per currency (a USD block and a KHR block), by category, today, recent, active alerts |
| Reports | GET /reports/monthly?month=, GET /reports/history?months=6 | Daily series, category vs previous month, past months; all per currency, history 6 months by default |
| Reports | GET /reports/export?month=&format=csv | CSV download |
| Alerts | GET, PUT /alert-settings; GET /alerts/current | Settings and what to show now |

## 8. API docs handoff to the UI team

One docs pack per module, delivered before the UI starts that module:

1. `openapi.json` generated from the Zod schemas, so docs cannot drift from the code
2. Swagger UI on the staging docs site, to try each call
3. API guide per module (Markdown, exported to Word `.docx` with Pandoc): purpose, endpoints, request and response examples, error codes, business rules
4. Ready-made test calls: a `.http` file for the VS Code REST Client, plus MSW mocks generated from `openapi.json`
5. A changelog entry; breaking changes get a new API version, never a silent edit

A module's docs are done when the UI developer can build the screen without asking a question.

## 9. Modules, phases and slices (API side)

A **phase** has one clear result. A **slice** is one task of about half a day to two days that can be reviewed and merged alone. Feature modules run **API → API docs → API test**, then hand off to the UI.

### M0 — Foundation

**Phase 0.1 — Repository and tooling**
- [ ] Create repo, `main` and `develop` branches, protected merge rules
- [x] TypeScript, ESLint, Prettier, Husky + lint-staged
- [x] `.dev.vars.example` and env checks with Zod (fail fast on missing values)
- [x] README: run locally in under 10 minutes

**Phase 0.2 — Supabase, Hyperdrive and Cloudflare accounts**
- [ ] Two Supabase Cloud projects (dev, prod), used as plain Postgres; create the `salary_app` role in each
- [ ] One Hyperdrive config per environment with that project's connection string; bind it in `wrangler.toml`
- [x] Check which Supabase connection string Hyperdrive accepts (the direct host, or the session-mode pooler string that Cloudflare's Supabase guide recommends)
- [ ] SMTP account on your mail server for reset emails; SPF, DKIM, DMARC on the mail domain
- [ ] Worker created; route `/api/*` on the app domain to it
- [ ] Session-cookie secret and SMTP password stored as Worker secrets

**Phase 0.3 — API skeleton**
- [x] Express app wrapped with `httpServerHandler`, `nodejs_compat` on; helmet, cors, JSON body limit, Workers rate limiting
- [x] Response envelope, error classes, one error handler
- [x] Structured JSON logs with a request id
- [x] `GET /health` that runs `select 1` through Hyperdrive (proves Express + Hyperdrive + postgres.js on Workers)
- [x] Measure PBKDF2 cost on the Worker: pick the highest iteration count that fits the plan's CPU limit
- [ ] Send one test email with Nodemailer from the Worker
- [x] OpenAPI generator and Swagger UI build

**Phase 0.4 — CI/CD**
- [x] Pipeline on every merge request: lint, type check, tests
- [x] `drizzle-kit migrate` applies new SQL files before deploy
- [x] `wrangler deploy` to staging from `develop`, production from `main`

### M1 — Database

**Phase 1.1 — Tables**
- [x] users, sessions, password_resets
- [x] categories (the API copies the 6 defaults on register)
- [x] income_settings, monthly_incomes
- [x] expenses, recurring_expenses
- [x] alert_settings with defaults

**Phase 1.2 — Security**
- [x] `salary_app` role with table rights only; RLS policies on every app table using `current_setting('app.user_id')`
- [x] `withUser(userId, fn)` helper: one transaction, `SET LOCAL app.user_id`, used by every service
- [x] Test with two users: B can never read or change A's rows, even through a query with no `where`

**Phase 1.3 — Functions and performance**
- [x] `monthly_summary(user, month)`
- [x] Indexes on expenses
- [x] Seed: one demo user with a month of spending (dev only)

### M2 — Auth and accounts

**Phase 2.1 — API**
- [x] Register: validate, hash the password, create user, default categories, income and alert settings in one transaction, start a session
- [x] Login and logout: check the hash, create or delete the session row, set or clear the `st_session` cookie (`HttpOnly; Secure; SameSite=Strict`)
- [x] Forgot and reset password: hashed one-time token, email with the link, all sessions deleted on reset
- [x] Auth middleware: hash the cookie value, load the session and user, extend the sliding expiry
- [x] Sessions list and sign out other devices
- [x] CSRF middleware: check `Origin` and the `X-Requested-With` header on POST, PUT, PATCH, DELETE
- [x] Stricter rate limit on auth routes (e.g. 10 tries per 15 minutes)

**Phase 2.2 — Docs:** auth guide (cookie name and flags, session lifetime, reset flow, CSRF header, error codes, password rules)

**Phase 2.3 — Test:** register → login → logout; reset flow; tokens never appear in a response body; cookies have HttpOnly, Secure, SameSite=Strict; request without the CSRF header refused; expired cookie; two users isolated

### M4 — Income

- **4.1 API:** GET/PUT `/income-settings`; GET/PUT/DELETE `/monthly-incomes`; service `getIncomeForMonth(user, month, currency)`
- **4.2 Docs:** income guide with "month override, else default"
- **4.3 Test:** default only; one month overridden; override deleted falls back

### M5 — Categories

- **5.1 API:** list, create, update, delete (archive when used); unique name per user; colour from allowed list; optional budget
- **5.2 Docs:** categories guide, including delete behaviour
- **5.3 Test:** duplicate name refused; deleting a used category keeps old reports correct

Added after v1.0, on request (2026-12-30):

- **5.4 Drag to sort:** `PUT /categories/order` takes the whole ordered list of ids and renumbers `sortOrder` 1..n in one transaction. One request for the whole arrangement, because a `PATCH` per moved row leaves the list half-reordered when one fails, and two drags racing interleave. Idempotent; a category left out is placed after those listed.
- **5.5 Icons:** optional `icon` per category, stored and returned as the **bare filename** of a file on the upload service. The API does not proxy the upload, holds no token for that service and deliberately knows no address for it: the client uploads with its own token, sends the filename back, and composes the display URL itself. A URL on the way in is a 422, so no caller-chosen URL is ever stored; `svg` is refused because the icons share one host. There is no `iconUrl` in the response — one was deployed on 2026-12-30 and removed the same day, because a URL built from a prefix hardcoded here went stale as soon as the file service was rearranged. Migration `0004_category_icons`.

### M6 — Spending

- **6.1 API:**
  - [x] Create, read, update, delete one expense, each with its own currency
  - [x] List with month, category, name search, sort, pagination
  - [x] Recurring expenses CRUD
  - [x] Cron Trigger job that creates repeats each month (daily run, safe to run twice)
- **6.2 Docs:** expenses and recurring guide with filter and sort examples
- **6.3 Test:** amount ≤ 0 refused; spending at 23:59 / 00:01 lands on the right day in Asia/Phnom_Penh; repeat created once per month

### M7 — Dashboard

- **7.1 API:** GET `/dashboard` (income, spent, remaining, safe per day, by category, today's items, recent items, active alerts)
- **7.2 Docs:** every formula written out
- **7.3 Test:** numbers match the database for the demo month

### M8 — Reports

- **8.1 API:** `/reports/monthly` (daily series with limit, category vs previous month); `/reports/history` (default 6 months, per currency); `/reports/export` CSV
- **8.2 Docs:** reports guide and CSV column list
- **8.3 Test:** search finds "coffee"; filters and totals agree; CSV opens in LibreOffice

### M9 — Alerts

- **9.1 API:** GET/PUT `/alert-settings`; GET `/alerts/current` (today over limit, category over budget, monthly threshold)
- **9.2 Docs:** each rule with an example
- **9.3 Test:** each rule on and off; custom limit replaces auto

### M10 — Profile and app settings

- **10.1 API:** PATCH `/me` (name, default currency, language, timezone, dark mode, avatar); change password
- **10.4 Avatar:** optional `avatar` per user, stored and returned as the **bare filename** of a file on the upload service -- the same split and the same rule as a category icon (5.5), shared in `src/lib/uploaded-image.ts` so the two cannot drift. A URL is a 422 and no URL is returned; the client composes it. Migration `0006_user_avatar`.
- **10.2 Docs:** profile guide
- **10.3 Test:** values saved and returned

### M11 — Hardening and release

- [x] OWASP Top 10 review, `pnpm audit`, secrets scan, CORS and headers check — `docs/setup/security-review.md`
- [~] ~~Nightly `pg_dump` of prod from CI, using the direct connection string (or Supabase backups on a paid plan), and a tested restore~~ — **dropped from v1** (decided 2026-12-18). There is no backup of production and no tested restore: if the Supabase project is lost, the data is lost. Supabase’s own backups on a paid plan are the cheapest way back in if that changes.
- [x] Daily job also deletes expired sessions and reset tokens
- [x] Monitoring: Workers Logs and analytics, health check on `/health` — `docs/setup/monitoring.md`. Cloudflare’s own Health Checks need a custom domain the account does not have yet; a scheduled GitHub probe stands in and is kept afterwards
- [x] Full API docs pack v1.0 (Swagger, Word guide, changelog) — `pnpm docs:pack`; Swagger and Redoc from the Zod schemas, the Word guide joined from the eight module guides by `scripts/build-guide.mjs`, and `CHANGELOG.md` cut at 1.0.0

*(M3, the UI component library, belongs to the UI plan.)*

## 10. Delivery order (API track)

| Milestone | API work | Gate |
| --- | --- | --- |
| 1 · Foundation | M0, M1 | Worker `/health` reaches Postgres through Hyperdrive on staging |
| 2 · Accounts | M2 + docs | A user can register and log in through the API |
| 3 · Core data | M4, M5, M6 + docs | Spending can be logged through the API |
| 4 · Insights | M7, M8, M9 + docs | Dashboard and report data correct for the demo month |
| 5 · Release | M10, M11, docs pack v1.0 | v1.0 in production |

The UI track builds each module's screens one step behind, using the docs pack.

## 11. Working rules

**A slice is done when:** merged via a reviewed merge request; lint, types and tests pass; the endpoint is in `openapi.json` with request, response and error examples.

| Do | Don't |
| --- | --- |
| Keep the session in one HttpOnly cookie only | Return tokens in JSON or let the UI store them |
| Run every query inside `withUser` so RLS applies | Query as the database owner, or skip the transaction |
| Write the Zod schema first; generate docs and UI types from it | Hand-write docs that can drift from the code |
| Validate every input at the API edge | Trust values from the UI, including `user_id` |
| Store money as numeric, send it as strings | Use JavaScript floats for money |
| Work out dates in the user's timezone | Use the server clock for "today" |
| Use only open-source, pure-JavaScript packages | Add paid SDKs, Docker, or native Node add-ons |
| Version the API (`/api/v1`) and log changes | Change a released endpoint silently |
| Keep secrets as Worker secrets | Commit `.dev.vars` or keys to Git |

## 12. Risks and open questions

| Risk | Effect | Plan |
| --- | --- | --- |
| An Express middleware or package fails on Workers | API work blocked | Prove it in M0 with `/health`; swap that part, or the router, for Hono |
| Day boundaries in the wrong timezone | Totals and alerts off by a day | Timezone on the profile; tests at 23:59 and 00:01 |
| Docs late or incomplete | UI waits or redoes work | Docs pack is part of "done"; MSW mocks let the UI start early |
| Money rounding | Totals don't match | Numeric in DB, strings in JSON |
| Auth emails land in spam | Users can't reset passwords | SPF, DKIM, DMARC in M0 |
| Free Supabase project pauses after a week idle | API down | The daily Cron Trigger job queries the database every day |
| Password hashing is slow on Workers | Login over the CPU limit | Measure PBKDF2 in M0; the Workers free plan allows 10 ms CPU per request, so login may need the Workers paid plan or a lower iteration count |
| Nodemailer cannot open SMTP from the Worker | No reset emails | Prove it in M0; fallback is a `mail_outbox` table drained by a small script on your own mail server |
| Hyperdrive cannot reach Supabase's direct host (IPv6 on the free plan) | No database | Use the session-mode pooler connection string, as Cloudflare's Supabase guide describes |

**Decisions (2026-12-14)**

| Question | Decision |
| --- | --- |
| Supabase plan for production | Free plan. The daily Cron Trigger queries the database so the project never sits idle; backups come from the nightly `pg_dump` in CI. |
| One currency per account, or both? | USD and KHR side by side. Every amount keeps its currency; totals, limits and alerts are per currency and never added together. |
| Export format for v1 | CSV only. |
| Default report history | 6 months. |
