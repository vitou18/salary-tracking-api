# Changelog

API changes the UI team needs to know about. PLAN section 8: a breaking change
gets a new API version, never a silent edit.

Dates are the day the change reached `main`. "Unreleased" means it is on `main`
but not yet deployed to production.

## Unreleased

### Added — Dashboard (`/api/v1/dashboard`)

PLAN M7. Guide: [docs/api/dashboard.md](docs/api/dashboard.md). Test calls:
[docs/api/dashboard.http](docs/api/dashboard.http).

- `GET /dashboard?month=` — income, spent, remaining, safe per day, by
  category, today's items, recent items and active alerts, per currency.

**Build the whole home screen from this one call.** It is answered inside a
single REPEATABLE READ transaction, so `income − spent` always equals
`remaining` and the totals always match the list beneath them. Assembling the
same screen from four endpoints reintroduces exactly the disagreement this
exists to prevent.

Every formula is written out in the guide and in the OpenAPI description.
The two that get confused:

- **`dailyLimit`** = `income ÷ daysInMonth` — one day's share of the month. It
  does not move as the month goes on.
- **`safePerDay`** = `remaining ÷ daysRemaining` — what can still be spent each
  day. It moves every time money is spent.

Rounding is always **down**, because each is an allowance; $350 over 31 days is
$11.29, and riel rounds to a whole riel. `safePerDay` is floored at zero rather
than going negative, and is `null` for a month with no days left.

Three things to build around:

- **`null` is not zero.** `income: null` means "no income in this currency" —
  show no progress bar, not a bar at 0 %.
- **A currency block appears when there is income in it _or_ spending in it.**
  A user paid only in dollars who bought one thing in riel still gets a KHR
  block with `income: null`. An account with nothing set up gets
  `currencies: []`, which is a real state and not a failure.
- **Alerts carry figures, not sentences.** `code`, `currency`, `limit`,
  `actual`, `categoryName` — and the UI writes the words, because a profile has
  `language: en | km`. `DAILY_OVER` and `CATEGORY_OVER` fire strictly over;
  `MONTHLY_THRESHOLD` fires at "reached", on purpose, because its job is to warn
  before the money is gone.

Nothing about alerts is stored: they are derived per request, so there is no
stale row claiming an over-budget that was fixed an hour ago. Reading and
changing the alert settings is still M9; this endpoint applies them.

### Added — Spending (`/api/v1/expenses`, `/recurring-expenses`)

PLAN M6. Guide: [docs/api/expenses.md](docs/api/expenses.md). Test calls:
[docs/api/expenses.http](docs/api/expenses.http).

- `GET /expenses` — filters (`month`, `categoryId`, `currency`, `q`), sort and
  pagination; `meta.total` is the filtered count.
- `POST /expenses`, and `GET`/`PATCH`/`DELETE /expenses/{id}`.
- `GET`/`POST /recurring-expenses`, and `GET`/`PATCH`/`DELETE
/recurring-expenses/{id}`.

**An expense carries one amount in one currency, flat** — `{ "currency": "USD",
"amount": "4.75" }`, not a list the way income does. Income is several amounts
at once; a purchase is one. Totals stay per currency and are never added.

**Zero is refused** (422), unlike on income. "I earned nothing in dollars this
month" is a fact; an expense of nothing is a mis-tap.

**`spentAt` is an instant, `localDate` is the day it falls on where the user
is.** Group by `localDate`; `spentAt.slice(0, 10)` gives the UTC day, which is
wrong for seven hours out of every twenty-four. In Phnom Penh,
`2026-12-22T16:59:00Z` and `2026-12-22T17:01:00Z` are two minutes apart and
belong to different days — and at a month boundary, to different months, which
is what `?month=` resolves correctly.

Two things to build around:

- **`currency` and `amount` must be sent together**, on create and on patch.
  One without the other is a 422: `"1000.50"` is fine in dollars and meaningless
  in riel, so it cannot be checked alone.
- **`DELETE /expenses/{id}` is 204 and permanent** — the opposite of
  `DELETE /categories/{id}`. A category is archived because old reports name it;
  an expense _is_ the history.

Repeats are rules, not spending. `dayOfMonth` is 1–28 so every repeat lands in
every month; `active: false` pauses one without losing it; `nextRunOn` says when
the next expense will be dated. **A new repeat never back-fills a day that has
already arrived** — created on the 17th for the 1st, its first expense is next
month's. A daily Cron Trigger creates the expenses and is safe to run twice:
each repeat is claimed by an UPDATE whose `WHERE` still requires
`lastRunMonth` to be behind.

### Changed — validation errors name which part of the request failed

An issue about the request _as a whole_ — an unrecognised key, or "give at least
one field to change" — now reports `field` as `(query)` or `(params)` when that
is where it came from, instead of always `(body)`. Issues with a path are
unchanged.

### Added — Categories (`/api/v1/categories`)

PLAN M5. Guide: [docs/api/categories.md](docs/api/categories.md). Test calls:
[docs/api/categories.http](docs/api/categories.http).

- `GET /categories` — ordered list; archived ones left out unless
  `includeArchived=true`.
- `POST /categories`, and `GET`/`PATCH`/`DELETE /categories/{id}`.

**`DELETE` does not always delete.** A category with spending or a repeat behind
it is **archived**, because it is the label on every past report; one that has
never been used is removed outright. The response is 200 with
`{ "outcome": "archived" | "deleted" }` rather than a 204, because the UI has to
say which happened. Every category carries `expenseCount` and `recurringCount`,
so the confirmation dialogue can be right before the button is pressed.

Two rules worth building messages around:

- **Archiving does not free the name.** A 409 on create may mean an _archived_
  category holds it. The message says so, and the kind thing is to offer
  "Restore Food" rather than an error. `PATCH { "archived": false }` restores.
- **`color` must be one of twelve.** The 422 lists the whole palette in its
  `issue`, so the UI need not hard-code it.

Budgets are optional, monthly, and carry their own currency; they are never
compared across currencies. An amount of `"0"` is a 422 — no budget is `null`.

### Added — Income (`/api/v1/income-settings`, `/monthly-incomes`, `/income/{month}`)

PLAN M4. Guide: [docs/api/income.md](docs/api/income.md). Test calls:
[docs/api/income.http](docs/api/income.http).

- `GET`/`PUT /income-settings` — default income per currency, mode and payday.
- `GET /monthly-incomes?year=` — the months that have an override.
- `GET`/`PUT`/`DELETE /monthly-incomes/{month}` — one month's override.
- `GET /income/{month}` — **what a month's income actually works out to**, per
  currency, each amount saying whether it came from an `override` or the
  `default`.

Three things to build against:

- **Income is a list, one entry per currency, not a figure.** A currency with no
  entry means no income in it at all, which is not the same as zero: reports
  leave that currency out rather than showing totals of `0`.
- **Amounts are strings, written the way each currency is.** USD takes two
  decimals, KHR none — riel has no subunit in circulation, so
  `{"currency": "KHR", "amount": "1000.50"}` is a 422, not a rounding.
- **Both `PUT`s replace rather than merge.** A currency left out of the body is
  cleared, which is how "I no longer earn in riel" is said. Read, modify, send
  the whole thing back.

Use `GET /income/{month}` whenever you need the figure. Do not reimplement
"override, else default" in the UI — the dashboard and reports go through the
same service function, so nothing can disagree about what a month's income was.

### Added — Auth and accounts (`/api/v1/auth/*`)

PLAN M2. Guide: [docs/api/auth.md](docs/api/auth.md). Test calls:
[docs/api/auth.http](docs/api/auth.http).

- `POST /auth/register` — creates the account with six default categories,
  income settings and alert settings in one transaction, and signs it in (201).
- `POST /auth/login` — 200 and the session cookie. A wrong password and an
  unknown address give the same 401, and take the same time.
- `POST /auth/logout` — 204, this device only.
- `GET /auth/sessions` — signed-in devices, the current one marked.
- `DELETE /auth/sessions/{id}` — sign one device out. Someone else's id gives
  the same 404 as one that does not exist.
- `POST /auth/forgot-password` — one-time link, valid 30 minutes. Always the
  same 200, whatever the address.
- `POST /auth/reset-password` — sets the new password and deletes **every**
  session of that account.

Two rules apply to the whole API from now on:

- **`X-Requested-With: salary-tracking` is required on every `POST`, `PUT`,
  `PATCH` and `DELETE`**, or the answer is 403 `CSRF_FAILED` before the body is
  read. Set it once in the fetch wrapper.
- **`credentials: 'include'` is required on every request**, or the cookie never
  leaves the browser and everything is a 401.

Passwords must be at least 12 characters. No composition rules.

### Added — earlier

- `GET /health` — service and database status, outside `/api/v1` and outside the
  rate limit (PLAN M0).
