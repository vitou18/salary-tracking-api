# Monitoring

PLAN M11: _Workers Logs and analytics, Cloudflare health check on `/health`._

Three questions, and where each is answered:

| Question                                    | Answered by                                            |
| ------------------------------------------- | ------------------------------------------------------ |
| Is the API up right now?                    | The scheduled probe in `.github/workflows/monitor.yml` |
| What happened in that one bad request?      | Workers Logs, searched by request id                   |
| Is anything getting slower or failing more? | The Workers dashboard metrics                          |

Everything here works on the free plan, and nothing in it costs money.

---

## 1. Workers Logs

Switched on in `wrangler.toml` for all three environments:

```toml
[observability]
enabled = true
head_sampling_rate = 1

[observability.logs]
invocation_logs = true
```

Sampling is 1 — keep everything. This API serves one household; there is no
volume to sample away, and a sampled figure is the wrong thing to debug a
single bad request with. The three environments repeat the block because
wrangler does not inherit it into `[env.*]`.

**Read them** in the dashboard under Workers & Pages → the Worker → Logs, or
live with:

```bash
pnpm exec wrangler tail --env staging --format pretty
pnpm exec wrangler tail --env production --format json
```

Retention on the free plan is short (days, not weeks). Anything that matters
beyond that has to be copied out while it is still there.

### What a line looks like

`src/lib/logger.ts` writes one JSON object per line, so every line is
searchable by field rather than by substring:

```json
{
  "level": "warn",
  "time": "2026-12-18T04:00:21.471Z",
  "message": "login failed: wrong password",
  "requestId": "9a3f…",
  "method": "POST",
  "path": "/api/v1/auth/login",
  "userId": "…"
}
```

`requestId` is the `cf-ray` header when Cloudflare supplied one, so a line here
and a line in Cloudflare's own logs are the same request. It also goes back to
the caller as `X-Request-Id` — when someone reports a problem, ask for that
value and search on it.

`userId` appears once the session is resolved. **No address, password, session
token or reset token is ever logged**; addresses are masked through
`maskEmail`. If you find one in a log line, that is a bug, not a setting.

### The vocabulary

Every message the code can emit, so queries can be written against a known set
rather than guessed. One line per request is always written, with the status
and duration, under `message: "request"`.

| Watch for      | Message                                                                    | Means                                                                                             |
| -------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Always**     | `unhandled error`                                                          | A 500. Carries the cause and stack. Should be zero.                                               |
| **Always**     | `daily job failed`                                                         | The cron could not reach Postgres at all.                                                         |
| **Always**     | `health check: database unreachable`                                       | What the probe in section 3 turns into an email.                                                  |
| Often          | `creating due recurring expenses failed`                                   | One step of the cron; the others still ran.                                                       |
| Often          | `sweeping expired auth rows failed`                                        | Same, for the session sweep.                                                                      |
| Often          | `mail failed`                                                              | A password reset was not delivered. The user is told nothing either way.                          |
| Often          | `rate limiter unavailable`                                                 | The binding failed; requests were let through rather than refused.                                |
| Daily          | `daily job finished`                                                       | With `expensesCreated` and `authRowsRemoved`. Its absence is the thing to notice — see section 5. |
| In an incident | `login failed: wrong password`, `rate limited`, `csrf: origin not allowed` | A burst of these together is someone trying it on.                                                |
| Normal         | `expense created`, `category updated`, `profile updated`, …                | Ordinary writes.                                                                                  |

`mail not sent: SMTP is not configured` and `password reset link` are
development-only: with no SMTP configured the link is logged instead of sent.
Seeing either in production means the SMTP secrets are missing.

---

## 2. Analytics

Nothing to configure. Cloudflare collects requests, errors, CPU time and
subrequests for every Worker whatever `[observability]` says; the Logs setting
only governs the log lines.

Dashboard → Workers & Pages → the Worker → Metrics. Worth a look after each
deploy and when something feels slow:

- **Requests and error rate.** A 500 should be rare enough to investigate
  individually.
- **CPU time, p99 in particular.** The free plan allows 10 ms per request and
  PBKDF2 spends most of it on sign-in: ~3.3 ms per 10,000 iterations, at 20,000
  today. If p99 approaches 10 ms, lower `PBKDF2_ITERATIONS` before users start
  meeting errors — the pepper is what makes a lower count acceptable
  (`docs/setup/runtime-measurements.md`).
- **Subrequests.** Each API call opens one Hyperdrive connection. A sudden rise
  means something is querying in a loop.

Hyperdrive has its own Metrics tab — query latency and connection reuse. It is
the first place to look when `databaseLatencyMs` climbs but the Worker is fine.

---

## 3. The health check

`GET /health` — no version prefix, no authentication, and deliberately outside
the rate limiter, so a monitor can never be throttled into a false alarm.

```json
{
  "data": {
    "status": "ok",
    "database": "ok",
    "environment": "production",
    "databaseLatencyMs": 138,
    "time": "2026-12-18T04:00:21.471Z"
  }
}
```

**200 when the database answers, 503 when it does not** — a down database is
never reported as a cheerful 200. That is the whole contract a monitor needs:
check the status code, and check `"database":"ok"`.

### The probe

`.github/workflows/monitor.yml` runs every 15 minutes, probing staging and
production from two matrix jobs. It tries three times about 15 seconds apart
before failing, because one timeout is a blip and a monitor that cries wolf
gets muted.

A failed run emails whoever owns the repository. That is the alerting — there
is no paid notification product in the loop.

**To switch it on**, set two repository variables (Settings → Secrets and
variables → Actions → Variables):

| Variable                | Example                                                                  |
| ----------------------- | ------------------------------------------------------------------------ |
| `HEALTH_URL_STAGING`    | `https://salary-tracking-api-staging.mengvuthvitou18.workers.dev/health` |
| `HEALTH_URL_PRODUCTION` | `https://salary-tracking.api.vitou.site/health`                          |

`/health` is at the **root**, not under `/api/v1`: no version in the path for
a monitor to track, and outside the rate limiter.

**Point it at the API host, never at the UI host.** That is not hypothetical
here. `https://salary-tracking.vitou.site/health` — the UI's address — answers
**200 with the single-page app's `index.html`**, because that is what an SPA
does with a path it does not recognise. A monitor aimed there would be
permanently, cheerfully green while the API was entirely down. It is the exact
failure this section exists to prevent, already set up and waiting on this
domain.

Production avoids the question by giving the API a hostname of its own, so the
whole host reaches the Worker and there is no path matching to get wrong.

Either one left unset is skipped with a notice rather than failing, so the
workflow is harmless before anything is deployed.

They are repository variables, not environment ones, even though `deploy.yml`
reads `vars.HEALTH_URL` from a GitHub Environment. Production may require a
reviewer, and a scheduled job that waits for approval every 15 minutes would be
worse than no monitor at all.

Reading a failure:

- **503 with `"database":"error"`** — the Worker is up and Postgres is not.
  Check Supabase first (a free project pauses after a week idle, which the
  daily cron is there to prevent), then the Hyperdrive config.
- **000** — curl got no answer. The Worker itself is not responding, or the
  domain is wrong.
- **Anything else** — read the body; it is the API's own error envelope.

### Cloudflare's own Health Checks

Not configured, because they cannot be yet: Health Checks are a zone-level
feature, so they need a custom domain on the account, and production still has
its `routes` line commented out in `wrangler.toml`.

Once a domain exists: uncomment both `routes` patterns in `wrangler.toml`,
then dashboard → the zone → Traffic → Health Checks, path `/health`, expected
code 200, every 60 seconds from two or three regions.
Keep the GitHub probe as well — it watches from outside Cloudflare, so it still
reports when Cloudflare itself is the problem.

---

## 4. After a deploy

`deploy.yml` already probes `/health` five times before calling the deploy
good, so a Worker that cannot reach Postgres fails the run rather than going
quietly live. Nothing extra to do.

---

## 5. What is not monitored

Written down because the gaps matter more than the coverage.

- **A cron that stops firing is invisible.** The daily job logs
  `daily job finished` every night, but nothing notices its _absence_ — and
  absence is exactly what a dropped trigger, a suspended account or a broken
  deploy looks like. The symptom would be repeats quietly not appearing and
  sessions never being swept.

  Closing it needs somewhere to record the last successful run so `/health` can
  report it and the probe can assert it was within 48 hours. That is a small
  table and a migration, which is why it is written here rather than built: it
  is a schema change, and that is a decision rather than a tidy-up. **Worth
  doing before v1.**

- **No aggregation or trend.** Workers Logs is a search tool, not a dashboard.
  "Were there more 500s this week than last?" cannot be answered on the free
  plan without exporting somewhere.

- **Alerting is one email on a failed workflow run.** No paging, no escalation,
  nothing at 03:00. Appropriate for an API serving one household; say so out
  loud rather than discovering it during an incident.

- **No synthetic check of a real user journey.** The probe proves the Worker
  can reach Postgres, not that sign-in works. A broken `PASSWORD_PEPPER` would
  pass every check here and fail every login.

- **Logs are short-lived** on the free plan. Copy anything that matters out
  while it is there.

---

## 6. Setup checklist

- [ ] Set `HEALTH_URL_STAGING` and `HEALTH_URL_PRODUCTION` as repository
      variables (section 3).
- [ ] Check the Logs tab shows lines after the first deploy — it is the fastest
      way to catch observability silently off.
- [ ] Look at CPU time p99 once real sign-ins are happening (section 2).
- [ ] Add Cloudflare Health Checks when the production domain exists.
- [ ] Decide on the cron-liveness signal in section 5.
