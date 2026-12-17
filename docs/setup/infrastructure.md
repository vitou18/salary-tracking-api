# Infrastructure setup (PLAN phase 0.2)

Everything here is done once per environment, by hand, in the Supabase and
Cloudflare dashboards. The repo holds the configuration that points at it
(`wrangler.toml`), never the credentials.

Work through it twice: once for **dev** (also used by staging) and once for
**prod**.

---

## 1. Supabase project

1. Create a Supabase Cloud project on the **free plan**. Name them
   `salary-tracking-dev` and `salary-tracking-prod`.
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

## 2. The `salary_app` role

In the Supabase SQL editor, run
[`drizzle/bootstrap/01-salary-app-role.sql`](../../drizzle/bootstrap/01-salary-app-role.sql)
after replacing the placeholder password with a long random one.

That gives you a second connection string — the one the API actually uses:

```
postgresql://salary_app.<PROJECT_REF>:<APP_PASSWORD>@aws-0-<REGION>.pooler.supabase.com:5432/postgres
```

> Supabase's pooler expects the project ref after the username, separated by a
> dot: `salary_app.abcdefghijklmnop`.

Two strings, two jobs:

| String | Role         | Used by                          | Stored in                                |
| ------ | ------------ | -------------------------------- | ---------------------------------------- |
| Owner  | `postgres`   | `drizzle-kit migrate`, `pg_dump` | `.env` locally, CI secret `DATABASE_URL` |
| App    | `salary_app` | the Worker, at every request     | the Hyperdrive config only               |

## 3. Apply the schema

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

For production, uncomment `routes` under `[env.production]` in `wrangler.toml`
so `/api/*` on the app domain reaches the Worker, then:

```bash
pnpm deploy:prod
```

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

- [ ] dev + prod Supabase projects created, owner passwords saved
- [ ] `salary_app` role created in both, password saved
- [ ] `pnpm db:migrate` applied to both
- [ ] Hyperdrive config created per environment, ids in `wrangler.toml`
- [ ] `SESSION_COOKIE_SECRET`, `PASSWORD_PEPPER` and `SMTP_PASSWORD` set for staging and production
- [ ] `PASSWORD_PEPPER` backed up somewhere other than Cloudflare
- [ ] SMTP mailbox working; SPF, DKIM and DMARC all pass
- [ ] staging Worker deployed, `/health` returns `database: "ok"`
- [ ] production route `/api/*` bound to the Worker
