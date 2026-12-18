# Security review — v1.0 release

PLAN M11, first item: _OWASP Top 10 review, `pnpm audit`, secrets scan, CORS and
headers check._

Reviewed on 2026-12-18 against commit `fac003c` (end of M10), covering all 26
endpoints, the middleware stack, both jobs, and the 13 runtime and development
dependencies. Everything below was checked by reading the code and then
confirming the behaviour by running it — against the Workers runtime, not Node.

The headline is one release blocker, now fixed: **every route outside
development answered 403.** Details in finding 1.

---

## 1. What was found

| #   | Finding                                                                           | OWASP                     | Severity      | Status           |
| --- | --------------------------------------------------------------------------------- | ------------------------- | ------------- | ---------------- |
| 1   | A guard mounted on the wrong path made the whole API 403 outside development      | A05 Misconfiguration      | **Blocker**   | Fixed            |
| 2   | 22 advisories against Nodemailer 6.10.1, which is in the Worker bundle            | A06 Vulnerable components | Medium        | Fixed            |
| 3   | `drizzle-orm` declared as a runtime dependency though the Worker never imports it | A06                       | Low           | Fixed            |
| 4   | `csv-stringify` declared and never used                                           | A06                       | Low           | Fixed            |
| 5   | A stored hash could ask for unbounded PBKDF2 iterations                           | A04 Insecure design       | Low           | Fixed            |
| 6   | `trust proxy` set but never used                                                  | —                         | Informational | Left, documented |
| 7   | `zod` array-exhaustion advisory                                                   | A06                       | Not reachable | Accepted         |
| 8   | Staging sends no HSTS                                                             | A05                       | Informational | Decision needed  |

Nothing was found in the areas that usually carry the risk in an app like this:
injection, access control between accounts, session handling, or password
storage. Section 3 says what was checked and how.

---

## 2. The findings in full

### 1. Every route outside development answered 403 — blocker, fixed

`src/modules/diagnostics/diagnostics.routes.ts` guarded its two probes with:

```ts
diagnosticsRouter.use(developmentOnly);
```

That router is mounted with no path prefix (`api.use(diagnosticsRouter)`), and
in Express a middleware added with `use()` and no path matches **every** request
that reaches the router. So outside development the guard ran for the whole API,
and answered:

```
POST /api/v1/auth/login   ->  403  Diagnostics are only available in development.
GET  /api/v1/expenses     ->  403  Diagnostics are only available in development.
GET  /api/v1/nope         ->  403  (not even a 404)
```

Confirmed by running the real Worker with `ENVIRONMENT=staging`. Nobody could
have registered, signed in, or read a figure. The first deploy would have been a
completely dead API, and the 403 names diagnostics, so the message points away
from the cause.

**Why 315 passing tests said nothing.** The whole suite ran with
`ENVIRONMENT: 'development'`, where the guard calls `next()` whatever the path.
The bug was invisible by construction.

The irony is that `middleware/auth.ts` already carries a comment explaining this
exact Express behaviour, and why `authed()` prepends the guard per route instead
of calling `use()`. Every feature router follows it. The one router that did not
is the one nothing covered.

Fixed two ways. The guard is now prepended per route, through a `devOnly()`
helper that mirrors `authed()`:

```ts
diagnosticsRouter.get('/diagnostics/pbkdf2', ...devOnly(asyncRoute(getPbkdf2Cost)));
diagnosticsRouter.post('/diagnostics/test-email', ...devOnly(asyncRoute(postTestEmail)));
```

And the blind spot itself is closed. `vitest.release.config.ts` runs
`tests/release/environment.test.ts` against the same Worker told it is
`staging`, asserting that an unknown path is still 404, a protected route still
401, a public route still reaches its own validation, and the only 403 left is
the CSRF guard — named explicitly, so the test cannot pass on the wrong 403.
Reintroducing the bug fails 3 of its 9 tests. `pnpm test:release` is now a step
in both CI and the deploy workflow.

This is the finding that justifies the milestone. It was not reachable by
reading the diff of any one commit; it needed the app run the way it is
deployed.

### 2. Nodemailer 6.10.1 — fixed

22 advisories, 5 of them high, on a package that **is** in the Worker bundle
(`src/lib/mailer.ts`). Upgraded to 10.6.7, which also ships its own types, so
`@types/nodemailer` was removed.

Honest reachability assessment, because it changes how alarmed to be: of the 22,
the ones that matter in principle are the `addressparser` flaws — quadratic
parsing, and several where a crafted address is delivered to a domain the header
does not name. `sendMail` is reached from exactly one place,
`/auth/forgot-password`, with `to: input.email`. That value has been through:

```ts
z.string().trim().toLowerCase().email(...).max(254)
```

Checked directly: Zod rejects every confusing form those advisories turn on —
`a>b@example.com`, `"a>b"@example.com`, `a(b)@example.com`,
`a@example.com,b@evil.com`, `a@example.com(x@evil.com)`. And `.max(254)` bounds
the quadratic cases to a 254-character input. The remaining advisories need
options this code never passes (`raw`, `envelope.size`, a transport `name`,
OAuth2).

So none of the 22 were reachable. They were upgraded anyway: carrying 22 known
advisories on a shipped dependency into v1.0 is not a thing to defend, and the
next person to add a second `sendMail` caller should not have to redo this
analysis.

Verified after the upgrade: typecheck clean, all 315 tests unchanged, and the
PLAN 0.3 probe re-run — Nodemailer 10 loads under `workerd`, builds a transport,
and attempts a real socket connect (refused, as intended, against a closed
port). A real delivery is still unverified; see section 4.

### 3 and 4. Two dependencies in the wrong place — fixed

`drizzle-orm` sat in `dependencies` though nothing under `src/` imports it: it is
used only by `drizzle/schema/*.ts` and `drizzle/seed.ts`, both development-time.
Moved to `devDependencies` at the same version.

That leaves its one high advisory (CVE-2026-39356, SQL injection through
`sql.identifier()` and `.as()` with untrusted input) outside the deployed
surface entirely. The version was deliberately **not** bumped: the schema is
static TypeScript with no runtime input anywhere near an identifier, and
`drizzle-orm` 0.45 is a different pairing with `drizzle-kit` 0.30 — changing it
risks the migration chain for a CVE that cannot be reached. Revisit when
`drizzle-kit` is next upgraded.

`csv-stringify` was declared and never imported. M8 wrote `src/lib/csv.ts`
instead, to control the BOM, the CRLF line endings and the formula-injection
guard. Removed. PLAN section 5's library table has been corrected.

`dependencies` is now exactly the eight packages the Worker actually bundles.

### 5. Unbounded iteration count in a stored hash — fixed

`parseHash` read the PBKDF2 iteration count from the stored string and checked
only `>= 1`. `verifyPassword` then spent it. A row reading
`pbkdf2$sha256$900000000$…` would burn the request's entire CPU budget on one
sign-in attempt.

Only reachable by something that can write the `users` table, which is already a
worse position than this protects against — so this is defence in depth, not a
vulnerability. But the ceiling costs one comparison, and `config/env.ts` already
caps `PBKDF2_ITERATIONS` at 1,000,000, so no hash this API writes can exceed it.
`parseHash` now rejects anything above that, with two tests.

### 6. `trust proxy` is set and never used — informational

`app.set('trust proxy', 1)` makes `req.ip` and `req.protocol` believe
`X-Forwarded-For`. Neither is read anywhere: `clientIp()` uses
`cf-connecting-ip`, which the edge sets and a client cannot forge, falling back
to the socket address. So the setting is inert today.

Left as it is — it is correct for one hop behind Cloudflare and removing it
would be a trap for whoever first reaches for `req.ip`. Noted here so that
reader knows the rate limiter deliberately does not use it.

### 7. `zod` array exhaustion — accepted, not reachable

CVE-2023-54404: a large array against a schema with no length constraint
accumulates one issue object per failing element. Two request bodies take
arrays, and both are capped at `CURRENCIES.length` (2):
`putAlertSettingsBodySchema.dailyLimitCustom` and
`putIncomeSettingsBodySchema.defaults`. Every other `z.array` in the codebase is
in a _response_ schema. The 64 KiB body limit bounds it again.

Not upgraded: the fix is in Zod 4, and this project is on Zod 3 with
`@asteasolutions/zod-to-openapi` pinned to the v3 API. A major upgrade of the
library every schema and the whole spec is built from, to close an advisory that
cannot be reached, is the wrong trade at a release gate. Worth doing as its own
piece of work afterwards.

### 8. Staging sends no HSTS — decision needed

`src/app.ts` enables HSTS only when `environment === 'production'`. Staging is
served over HTTPS like everything else on `workers.dev`, so it could carry it
too. Asserted in `tests/release/environment.test.ts` as it stands, so the
behaviour is a decision somebody made rather than something nobody noticed.

---

## 3. What was checked and found sound

Recorded so the next review can start from the gaps rather than re-deriving
this.

**A01 Broken access control.** Every service call runs inside `withUser` or
`withUserSnapshot`, which set `app.user_id` transaction-locally so the row-level
security policies apply; a query that forgets its `where` clause returns nothing
rather than another account's rows. The four `withoutUser` calls are all in
`auth.service.ts` — sign-in, reset request, reset completion — and reach the
database only through `SECURITY DEFINER` functions that return one row for one
exact address. `tests/rls.test.ts` exercises this against real tables.

**A02 Cryptographic failures.** PBKDF2-SHA256 through WebCrypto, with an HMAC
pepper held only in Worker secrets so a stolen database cannot be attacked
offline; iteration count and pepper id travel with each hash, so both can be
rotated without locking anyone out. Session and reset tokens are 256 bits of
`crypto.getRandomValues`, stored only as SHA-256. Both comparisons are
constant-time. The session cookie is `HttpOnly; Secure; SameSite=Strict`, and no
token is ever returned in a response body.

**A03 Injection.** Every query is a parameterised `postgres.js` tagged template.
The one `tx.unsafe()` call, in `orderBy`, takes its value from a fixed
`SORT_COLUMNS` record keyed by a `z.enum` — no caller-supplied string can reach
it. `LIKE` searches go through `escapeLike`. CSV export escapes the four formula
leaders plus tab and CR, and marks which columns hold user text; 13 tests cover
it.

**A04 Insecure design.** Finding 5 above was the only gap. `PUT /me/password`
requires the current password even behind a valid session, is rate-limited per
account rather than per IP, and revokes every other session in the same
transaction as the hash update.

**A05 Misconfiguration.** Finding 1 above. Otherwise: `x-powered-by` and `etag`
disabled, helmet sending CSP `default-src 'none'`, `frame-ancestors 'none'`,
`no-referrer`, `nosniff`, and same-origin COOP/CORP — all confirmed present on a
live response.

**A07 Authentication failures.** Any of the three failure modes — no cookie, bad
signature, expired or unknown session — returns the same 401, and clears the
cookie so the next request costs no database lookup. `/auth` routes sit behind
the stricter limiter.

**A08 Integrity failures.** `pnpm install --frozen-lockfile` everywhere, no
`postinstall` from a third party, no dynamic code loading.

**A09 Logging failures.** Structured JSON with a request id taken from `cf-ray`
when present. Addresses are masked through `maskEmail`; passwords, session
tokens and reset tokens are never logged. A 500 logs its cause and stack but
answers "Something went wrong on our side."

**A10 SSRF.** The only outbound connection is SMTP to a configured host.

**CORS.** `origin` is the validated `APP_ORIGIN` list, never a wildcard and
never a reflection of the request; `credentials: true` is safe against that
list. Allowed headers are `Content-Type` and `X-Requested-With`; exposed are
`X-Request-Id`, `Retry-After`, `Content-Disposition`.

**CSRF.** The custom header cannot be set cross-origin without a preflight this
API only grants to `APP_ORIGIN`, and the `Origin` header is enforced when
present. Both run before the body is read. `tests/openapi.test.ts` holds all 19
mutating operations to declaring the header in the spec.

**Body handling.** A 64 KiB limit, enforced on both the declared
`Content-Length` and the stream as it arrives; only `application/json` accepted.

**Secrets scan.** No `.env` or `.dev.vars` has ever been committed, on any
branch, in the whole history — only the two `.example` files, which hold
placeholders. A scan of all tracked content for JWTs, private keys, AWS and
GitHub and Slack token shapes, populated connection strings and long assigned
secrets found nothing but placeholders and clearly-named test fixtures.

---

## 4. Still open

Not blockers for the review, but they belong to whoever finishes M11.

- **A real password-reset email has never been sent.** Nodemailer is only known
  to open a socket under `workerd`. Confirm against the real mail server on
  staging, and check `mail_outbox` is not blocked on the account.
- **PBKDF2 cost has not been measured on the edge.** 20,000 iterations was
  chosen from a local measurement; `docs/setup/runtime-measurements.md` still
  lists this as open.
- **Zod 4**, per finding 7.
- **HSTS in staging**, per finding 8.
- **Account deletion** is in neither column of PLAN section 2's scope table.
  Unspecified rather than excluded, and worth deciding before v1.
- The three remaining M11 items — backups with a tested restore, monitoring, and
  the v1.0 docs pack — all need Cloudflare and Supabase account access.

---

## 5. Re-running this

```bash
pnpm audit                 # advisories; CI runs this on every build
pnpm test                  # 317 tests as development
pnpm test:release          # 9 tests as staging — the deployed shape
pnpm test:all              # both
```

`pnpm audit` reported 48 vulnerability paths before this review and 26 after.
All 26 are development-only except the Zod one, which finding 7 shows is not
reachable.
