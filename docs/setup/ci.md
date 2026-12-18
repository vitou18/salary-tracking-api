# CI/CD (PLAN phase 0.4)

Three GitHub Actions workflows:

| Workflow                                             | Runs on                                                        | What it does                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`ci.yml`](../../.github/workflows/ci.yml)           | every pull request, and pushes to `main` and `develop`         | format check, lint, type check, tests (both suites), builds the OpenAPI docs, `pnpm audit`                |
| [`deploy.yml`](../../.github/workflows/deploy.yml)   | pushes to `develop` → staging, `main` → production; or by hand | the same gates, then migrations, then `wrangler deploy`, then a `/health` check                           |
| [`monitor.yml`](../../.github/workflows/monitor.yml) | every 15 minutes                                               | probes `/health` on staging and production; a failed run is the alert. See [monitoring.md](monitoring.md) |

Migrations run **before** the deploy, so new code never meets an old schema.
The `/health` check afterwards fails the run if the Worker cannot reach Postgres
through Hyperdrive — the gate for milestone 1 in PLAN section 10.

---

## One-time GitHub setup

### Branches

- `main` — production. Protect it: require a pull request, require the `verify`
  check, no direct pushes.
- `develop` — staging. Same, less strict if you prefer.

### Environments

Settings → Environments. Create **`staging`** and **`production`**. Keeping them
separate is what stops a production secret being used on staging, and it lets
production require a manual approval (add yourself under _Required reviewers_).

Per environment:

| Kind     | Name                    | Value                                                                                                                                              |
| -------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secret   | `DATABASE_URL`          | The **owner** connection for that environment's Supabase project. Migrations create tables, grants and RLS policies, which `salary_app` cannot do. |
| Secret   | `CLOUDFLARE_API_TOKEN`  | See below.                                                                                                                                         |
| Secret   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID.                                                                                               |
| Variable | `HEALTH_URL`            | e.g. `https://salary-tracking-api-staging.<subdomain>.workers.dev/health`. Left unset, the post-deploy check warns and passes.                     |
| Variable | `DOCS_SERVER_URL`       | The API base URL written into `openapi.json`, e.g. `https://staging.salary-tracking.example/api/v1`.                                               |

### Cloudflare API token

My Profile → API Tokens → Create Token → _Edit Cloudflare Workers_, then narrow
it to this account. It needs:

- Account → Workers Scripts → Edit
- Account → Workers KV Storage → Edit (Wrangler reads it during deploy)
- Account → Cloudflare Pages → Edit (only for the docs site)
- Zone → Workers Routes → Edit (only if production serves on your own domain)

The token is not scoped per environment, so the same value goes in both. Rotate
it if it ever appears in a log.

### Worker secrets are not GitHub secrets

`SESSION_COOKIE_SECRET` and `SMTP_PASSWORD` are set once per environment with
`wrangler secret put` and are **not** in GitHub. `wrangler deploy` leaves
existing secrets alone. See
[infrastructure.md](infrastructure.md) section 5.

The database connection string is never a Worker secret either — it lives only
in the Hyperdrive config.

---

## The docs pack

`pnpm docs:pack` builds both halves of what PLAN section 8 calls the docs
pack, from the same sources the repository already holds:

| Command             | Builds                                                                     | From                             |
| ------------------- | -------------------------------------------------------------------------- | -------------------------------- |
| `pnpm docs:openapi` | `docs/site/` — `openapi.json`, Swagger UI, Redoc                           | the Zod schemas                  |
| `pnpm docs:guide`   | `docs/dist/` — one combined Markdown file, and Word if Pandoc is installed | the eight `docs/api/*.md` guides |

Nothing in either is written by hand, so neither can drift from the code or
from the guides the UI team reads. Both outputs are git-ignored.

**CI** runs both on every pull request. The spec build proves the schemas can
still produce a spec; the guide build joins the eight guides and fails if any
cross-reference between them no longer resolves, or if a code fence was left
open — the two ways joining files goes wrong without anyone noticing until it
is in somebody’s inbox.

**Pandoc is installed only in the deploy job**, which is where the `.docx` is
produced and uploaded as an artifact (90 days). It is a tool, never a
dependency: nothing imports it and nothing ships it. On a machine without it,
`pnpm docs:guide` still writes the Markdown and prints the exact command to
finish the job.

---

## Two test suites, and why

CI and the deploy workflow both run `pnpm test` and then `pnpm test:release`.

They are the same Worker; what differs is the `ENVIRONMENT` binding.
`pnpm test` runs everything as `development`, which is quick and needs no
pepper. `pnpm test:release` runs `tests/release/` as `staging` — the shape the
app is actually deployed in.

The second suite exists because the first cannot see env-conditional code. A
guard mounted on the wrong path once answered 403 to every route outside
development, and 315 passing tests said nothing, because in development that
guard called `next()` whatever the path. It would have been found on the first
deploy, by the whole API being dead. See `docs/setup/security-review.md`,
finding 1.

So keep `tests/release/` small and keep it about the deployed shape:
env-conditional middleware, headers that only appear in production, routes
that are supposed to disappear. Everything else belongs in the main suite.

---

## What CI does not do yet

- **No database in CI.** Tests that need real tables read `TEST_DATABASE_URL`
  and skip without it, so pull requests from forks need no credentials. Once M1
  lands, point it at a scratch database to run the row-level security tests
  (PLAN 1.2) on every pull request.
- **Nightly `pg_dump`** of production (PLAN M11) is not written yet; it belongs
  in its own scheduled workflow, with a restore that is actually tested.
- `pnpm audit` reports but does not block. A new advisory can appear without
  anything in the repo changing, and a red build nobody can fix teaches people
  to ignore red builds.
