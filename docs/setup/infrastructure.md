# Infrastructure setup (PLAN phase 0.2)

Done once per environment. The Supabase project and the Cloudflare pieces are
dashboard work; everything inside the database is one command
(`pnpm db:provision`, section 2-3). The repo holds the configuration that points
at it (`wrangler.toml`), never the credentials.

Work through it twice: once for **dev** (also used by staging) and once for
**prod**.

---

## What exists today

Last deployed 2026-12-18.

| Piece             | Staging                                                         | Production                                                                              |
| ----------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Supabase project  | `bovwgzmhylxzhvwbxyfd`, `ap-southeast-1`                        | **the same one**                                                                        |
| Hyperdrive config | `c99e7904e4824e2d8763cc63de5dfa02` (`salary-tracking-staging`)  | `2278cf1fba2d428ea99b1a7d278d3713` (`salary-tracking-production`) — caching off on both |
| Worker            | `salary-tracking-api-staging`                                   | `salary-tracking-api`                                                                   |
| URL               | https://salary-tracking-api-staging.mengvuthvitou18.workers.dev | https://salary-tracking.api.vitou.site (custom domain)                                  |
| UI it serves      | —                                                               | https://salary-tracking.vitou.site                                                      |
| Secrets set       | `SESSION_COOKIE_SECRET`, `PASSWORD_PEPPER`                      | the same two, same pepper                                                               |
| Cron              | `15 0 * * *`                                                    | `15 0 * * *` — **both fire against the one database**                                   |
| HSTS              | off (production-only by design)                                 | `max-age=31536000; includeSubDomains`                                                   |
| SMTP              | not configured; reset links are logged, not sent                | the same                                                                                |

### One database, three environments

Production, staging and local development all point at the single Supabase
project. That was the choice on 2026-12-18, so the data already in it — a real
account and its spending — carried through to production rather than being left
behind in a project nobody would open again.

It is a real trade, so the consequences are listed rather than implied:

- **`pnpm test` writes to the production database.** The suite registers
  accounts, exercises them and deletes them again, against whatever
  `TEST_DATABASE_URL` points at. It cleans up after itself and has not left a
  row behind yet, but a run that dies halfway could. Point `TEST_DATABASE_URL`
  at a scratch project before that matters.
- **Two crons fire at 00:15 UTC**, one per Worker, against the same rows. Safe
  by construction — `create_due_recurring_expenses` claims each repeat with an
  UPDATE whose WHERE still requires `last_run_month` to be behind the current
  month, so the second run inserts nothing — but safe by design, not by
  accident. The design is in
  `drizzle/migrations/0003_recurring_expenses_job.sql`.
- **Anything done on staging shows up in production.** Staging is no longer the
  place to try something destructive.

Splitting them later is one new Supabase project, `pnpm db:provision` against
it, and a new connection string on the `salary-tracking-production` Hyperdrive
config. Nothing in the repository changes — which is why production has its own
config rather than sharing staging's.

Two further consequences of the shared database:

- Staging uses the **same `PASSWORD_PEPPER` as `.dev.vars`**, and has to. The
  hashes already in that database were made with it; a different pepper would
  make every existing account unable to sign in, with no error that explains
  why. A new pepper for staging is possible, but only by setting the old one as
  `PASSWORD_PEPPER_PREVIOUS` at the same time.
- `SESSION_COOKIE_SECRET` is **not** shared, and does not need to be. It only
  decides which cookies this deployment will accept, so a fresh one just means
  signing in again.

### Why the API is a subdomain of the UI's domain

The session cookie is `SameSite=Strict`, and "same site" is decided by the
registrable domain — `vitou.site` — not by the hostname. So a browser on
`salary-tracking.vitou.site` will send the cookie to
`salary-tracking.api.vitou.site`, and **would never have sent it to a
`workers.dev` address**: every call would have been a 401 with nothing in the
logs to explain why. That constraint decided the address.

A different host is still a different _origin_, so CORS applies.
`APP_ORIGIN=https://salary-tracking.vitou.site` is what makes the UI's
credentialed requests legal, and it is the same list the CSRF origin check
accepts. Verified live: a preflight from the UI origin returns the allow
headers with credentials, one from any other origin returns none, and a write
carrying a forged `Origin` is 403.

Staging's `APP_ORIGIN` is still the placeholder, so **no browser can call
staging** — Bruno, curl and the `.http` files are unaffected, as they send no
`Origin`.

Preview URLs are off for both environments; see the comment in
`wrangler.toml` for why.

---

## 1. Supabase project

1. Create a Supabase Cloud project on the **free plan**. Name them
   `salary-tracking-dev` and `salary-tracking-prod`.

   **Pick the region before anything else: Southeast Asia (Singapore),
   `ap-southeast-1`.** The region cannot be changed afterwards — moving means a
   new project — and it sets the latency of every single request for the life of
   the app.

   This is not a small effect, and it has been measured both ways. The first
   dev project went to `eu-west-1`; it was recreated in `ap-southeast-1`. From
   Phnom Penh:

   |                                       | `eu-west-1`    | `ap-southeast-1` |
   | ------------------------------------- | -------------- | ---------------- |
   | Connect + one query, cold             | 1,790–2,035 ms | **133–284 ms**   |
   | A second query on the same connection | —              | **26–35 ms**     |
   | `/health` through `wrangler dev`      | 1,539 ms       | **155–237 ms**   |
   | The whole test suite                  | 205 s          | **42 s**         |

   Most of the cold figure is the TLS handshake, which Hyperdrive absorbs in
   production by keeping warm connections at the edge. What it cannot absorb is
   the distance: every query still crosses to the region and back, and the
   dashboard runs several per request.

   Choose the region nearest the people using the app, not the one nearest you.

2. Save the database password shown at creation — that is the `postgres` owner
   password, used for migrations.
3. Project Settings → Database → **Connection pooling** → _Session mode_. Copy
   that string. You need the **session-mode pooler** host (port 5432), not the
   direct host: on the free plan the direct host resolves to IPv6 only and
   Hyperdrive cannot reach it. This is the open question in PLAN 0.2, and the
   pooler string is the answer.

   ```
   postgresql://postgres.<PROJECT_REF>:<OWNER_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres
   ```

   _Session_ mode, not _transaction_ mode: the API relies on `SET LOCAL` inside
   a transaction, and Hyperdrive does its own pooling in front.

## 2–3. The `salary_app` role and the schema

One command, against a project that has nothing in it yet:

```bash
pnpm db:provision -- \
  --owner "postgresql://postgres.<REF>:<OWNER_PW>@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres" \
  --seed --write-dev-vars
```

It does, in order, and stops at the first thing that does not hold:

1. checks the owner can create roles, and reports whether it bypasses RLS
   (on Supabase it does — see below);
2. applies
   [`drizzle/bootstrap/01-salary-app-role.sql`](../../drizzle/bootstrap/01-salary-app-role.sql):
   `citext`, `pgcrypto`, `pg_trgm`, the `salary_app` role with a freshly
   generated 192-bit password, grants and default privileges;
3. checks the role came out with **no** superuser, **no** BYPASSRLS and **no**
   createrole;
4. runs every migration as the owner;
5. counts what the migrations should have produced — 9 tables, row-level
   security on all 9, one policy each, 7 functions — and fails if any is missing;
6. connects **as `salary_app`** and runs `select count(*) from users` with no
   `app.user_id` set. That must come back `0`, even on a seeded database. A
   non-zero answer is the single clearest sign that RLS is not actually
   protecting anything, and it is the mistake this whole design exists to
   prevent;
7. with `--seed`, loads the demo month;
8. with `--write-dev-vars`, points `.dev.vars` at the new database so
   `pnpm dev` and `TEST_DATABASE_URL` work immediately.

It then prints the `wrangler hyperdrive create` command with the `salary_app`
string filled in. That string is a credential: the Hyperdrive config is the only
place it belongs.

Useful flags: `--app-password <pw>` to supply the password rather than generate
one (needed when the role already exists), `--reset-password` to change an
existing role's password (which breaks any Hyperdrive config still holding the
old one), and `--quiet-secret` to keep the connection string off the terminal.

So there are two strings, with two jobs:

| String | Role         | Used by                          | Stored in                                |
| ------ | ------------ | -------------------------------- | ---------------------------------------- |
| Owner  | `postgres`   | `drizzle-kit migrate`, `pg_dump` | `.env` locally, CI secret `DATABASE_URL` |
| App    | `salary_app` | the Worker, at every request     | the Hyperdrive config only               |

> Supabase's pooler expects the project ref after the username, separated by a
> dot: `salary_app.abcdefghijklmnop`. The script builds that for you.

**Why two roles at all:** Supabase's `postgres` role has `rolbypassrls = true`.
Point the Worker at it and every policy in migration 0001 is silently skipped —
and the two-user isolation test would pass against a database with no protection
whatsoever. Step 6 above is there to catch exactly that.

### Doing it by hand instead

Paste
[`drizzle/bootstrap/01-salary-app-role.sql`](../../drizzle/bootstrap/01-salary-app-role.sql)
into the Supabase SQL editor with the placeholder password replaced, then:

```bash
pnpm db:migrate          # runs as the owner, against .env DATABASE_URL
```

## 4. Hyperdrive

One config per environment, holding the **`salary_app`** string:

```bash
wrangler hyperdrive create salary-tracking-dev \
  --connection-string="postgresql://salary_app.<REF>:<APP_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres"

wrangler hyperdrive create salary-tracking-prod \
  --connection-string="postgresql://salary_app.<REF>:<APP_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres"
```

Each prints an id. Put them in `wrangler.toml` in place of
`REPLACE_WITH_DEV_HYPERDRIVE_ID` and `REPLACE_WITH_PROD_HYPERDRIVE_ID`. The id
is not a secret; the connection string never leaves Cloudflare.

Verify:

```bash
wrangler hyperdrive list
```

## 5. Worker secrets

```bash
# 32+ random characters
openssl rand -base64 32

wrangler secret put SESSION_COOKIE_SECRET --env staging
wrangler secret put PASSWORD_PEPPER       --env staging
wrangler secret put SMTP_PASSWORD         --env staging
wrangler secret put SESSION_COOKIE_SECRET --env production
wrangler secret put PASSWORD_PEPPER       --env production
wrangler secret put SMTP_PASSWORD         --env production
```

`PASSWORD_PEPPER` is the one secret here you cannot regenerate: every stored
password hash depends on it, and losing it means a password reset for every
user. Keep a copy wherever your other irreplaceable secrets live. The Worker
refuses to start without it outside development, so it cannot be left off a
deploy by accident. See
[runtime-measurements.md](runtime-measurements.md) for why it exists.

Non-secret SMTP values (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM`) can
go in `[env.*.vars]` in `wrangler.toml`, or be set as secrets too — the Worker
reads them the same way.

## 6. Mail

1. Create a `no-reply@` mailbox on your own mail server, SMTP on port 465 (TLS).
2. Publish DNS records on the sending domain, or reset mail lands in spam
   (PLAN section 12):

   | Record | Host                    | Value                                                                |
   | ------ | ----------------------- | -------------------------------------------------------------------- |
   | SPF    | `@`                     | `v=spf1 mx a ip4:<MAIL_SERVER_IP> -all`                              |
   | DKIM   | `<selector>._domainkey` | the public key your mail server generates                            |
   | DMARC  | `_dmarc`                | `v=DMARC1; p=quarantine; rua=mailto:dmarc@<domain>; adkim=s; aspf=s` |

3. Confirm with a message to a Gmail address and check _Show original_ for
   `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`.

## 7. Worker and route

```bash
pnpm deploy:staging
```

For production, uncomment **both** `routes` patterns under
`[env.production]` in `wrangler.toml`, then:

```bash
pnpm deploy:prod
```

`/api/*` is the API itself; `/health` is separate because it is mounted at the
root, outside the version prefix and outside the rate limiter, so a monitor can
reach it without either. With only the `/api/*` pattern the Worker never
receives `/health`, and every health check would quietly be measuring whatever
else answers on that hostname instead. See
[monitoring.md](monitoring.md).

The UI on Cloudflare Pages serves everything else on the same hostname, which is
what makes the `SameSite=Strict` cookie and the origin check work (PLAN 4.6).

## 8. Check it

```bash
curl -i https://<worker>.workers.dev/health
```

```json
{ "data": { "status": "ok", "database": "ok", "environment": "staging" } }
```

A `database` of `"error"` means Hyperdrive cannot reach Supabase — recheck that
the config holds the **session-mode pooler** string and that `salary_app` can
log in.

---

## Checklist

- [~] one Supabase project in `ap-southeast-1`, owner password saved; serves all three environments, by choice
- [x] `pnpm db:provision` run, salary_app check passed
- [ ] `salary_app` password saved wherever the Hyperdrive config is recorded
- [x] Hyperdrive config per environment, both ids in `wrangler.toml`
- [~] `SESSION_COOKIE_SECRET` and `PASSWORD_PEPPER` set for staging and production; no `SMTP_PASSWORD` anywhere
- [ ] `PASSWORD_PEPPER` backed up somewhere other than Cloudflare
- [ ] SMTP mailbox working; SPF, DKIM and DMARC all pass
- [x] staging Worker deployed, `/health` returns `database: "ok"`
- [x] production reachable at `salary-tracking.api.vitou.site` (custom domain, whole host)
