# Changelog

API changes the UI team needs to know about. PLAN section 8: a breaking change
gets a new API version, never a silent edit.

Dates are the day the change reached `main`. "Unreleased" means it is on `main`
but not yet deployed to production.

## Unreleased

### Added — a profile picture

**`avatar` on the user** — `PATCH /me` accepts it, and it appears on the user
object everywhere one does: `GET /me`, register and login all return the same
shape, so there is still exactly one answer to "what is a user".

| Field    | What it is                                                               |
| -------- | ------------------------------------------------------------------------ |
| `avatar` | The bare filename, or `null`. Send it back unchanged on a later `PATCH`. |

`null` for every existing account. `avatar: null` removes the picture; leaving
the field out leaves it alone, so a rename cannot lose it.

**The API does not upload the file** — the same split as a category icon, for the
same reason: the upload service needs a token that is not this API's, and this
API does not know where that service is. The client uploads with its own token
and sends the filename here. **A URL is a 422**, including one on the upload
service itself, and there is no avatar URL in the response: compose it on your
own side.

Accepted extensions are `png jpg jpeg webp avif gif svg`, the same list category
icons use. That is now one rule in `src/lib/uploaded-image.ts` rather than two
copies — both fields are backed by a database check constraint built from the
same pattern, so a rule that drifted would turn a clean 422 into a 500.

Nothing is breaking. `avatar` is additive and `null` until set; every existing
request body is still valid. A client that pins the user object's key set will
see one new key — `tests/profile.test.ts` asserts that set deliberately, which is
what caught it here.

- Migration `0006_user_avatar` — one nullable column and a check that keeps it a
  filename. Additive, so it is safe to apply before the Worker is deployed.
- Guide: [profile.md section 2](docs/api/profile.md), "The profile picture is not
  uploaded here".
- `profile.http` requests 29–31.

### Changed — a category icon may be an SVG

`icon` now also accepts a `.svg` filename. Migration `0005_category_icons_svg`
widens the database check to match; existing rows are unaffected. An SVG can
carry script, so show it through `<img>` or serve it with a `sandbox`
Content-Security-Policy, as the UI’s `/uploads` proxy does.

### Added — categories can be dragged into order, and can carry an icon

**`PUT /categories/order`** — the drag-and-drop endpoint. Send the whole list of
ids, top first; they are numbered `sortOrder` 1..n in one transaction and the
complete list comes back in its new order.

One request for the whole arrangement, not one `PATCH` per moved row. A row-at-a-
time drag leaves the list half-reordered if the third request fails, and two
drags racing interleave into an order nobody chose. Sending the same body twice
changes nothing the second time — `updatedAt` does not even move, because
`sortOrder` is only written for rows that actually changed position.

A category left out of the list is placed **after** those listed, keeping its
position relative to the other omitted ones, so the UI can send just the
unarchived list it is showing. An id that is not one of the account's categories
is a **404** and nothing is reordered; a repeated id is a **422**.

`PATCH /categories/{id}` still takes a single `sortOrder`. It is for "move this
one to the top", not for a drag.

**`icon` on every category** — `POST` and `PATCH` accept it, and the response
carries it on every category everywhere one appears:

| Field  | What it is                                                               |
| ------ | ------------------------------------------------------------------------ |
| `icon` | The bare filename, or `null`. This is what to send back on a later PATCH |

`null` for the six defaults and for every existing category.

**The API does not upload the file, and does not know where the upload service
is.** The client uploads the image with its own token, gets a filename back, and
sends that filename here. **A URL is a 422**, including one on the upload service
itself; a trailing `?v=2` is stripped. Only a filename is ever stored, so there
is no caller-chosen URL in the database to echo back into an `<img src>`.

**Compose the icon's URL on your own side.** This API returns the filename and
nothing more — there is deliberately no `iconUrl` field. One was returned by the
production deploy of 2026-12-30 and **removed the same day**, before this section
was given a version: the URL it built came from a prefix hardcoded in the API,
which turned out to address JSON metadata rather than image bytes, and the folder
behind it then moved. Nothing consumed it — the UI composes its own path — so the
removal breaks no client, but a field the API cannot keep correct is worse than
no field.

Accepted extensions are `png jpg jpeg webp avif gif`. **`svg` is refused**: an
SVG is a document that can carry script, and every account's icons share one
host, so a crafted icon would run in that host's origin against every other file
on it.

Nothing is breaking. `icon` is additive and `null` until set; every existing
request body is still valid.

- Migration `0004_category_icons` — one nullable column and a check that keeps
  it a filename. Additive, so it is safe to apply before the Worker is deployed.
- Guide: [categories.md section 4](docs/api/categories.md) for icons, and the
  `PUT /categories/order` entry in section 2.
- `categories.http` requests 24–29 (the drag) and 30–34 (icons).

## 1.0.0 — 2026-12-18

The first release: **40 operations across 26 paths**, every one of them in
`openapi.json` with request, response and error examples. PLAN M0 to M11.

Cut on `main`. It is **not deployed to production** — there is no production
environment yet, and the account work it needs (the prod Supabase project, the
Hyperdrive configs, the Worker route, SMTP) is still open. The version is fixed
now so the UI team has something stable to build against.

The entries below this summary are the running record of how it got here,
newest first. If you are starting now, read [docs/api/auth.md](docs/api/auth.md)
first — its two rules and its error-code table apply to every other module.

### What there is

| Module                   | Operations | Guide                                     |
| ------------------------ | ---------- | ----------------------------------------- |
| Auth and accounts        | 7          | [auth.md](docs/api/auth.md)               |
| Income                   | 7          | [income.md](docs/api/income.md)           |
| Categories               | 5          | [categories.md](docs/api/categories.md)   |
| Spending                 | 10         | [expenses.md](docs/api/expenses.md)       |
| Dashboard                | 1          | [dashboard.md](docs/api/dashboard.md)     |
| Reports                  | 3          | [reports.md](docs/api/reports.md)         |
| Alerts                   | 3          | [alerts.md](docs/api/alerts.md)           |
| Profile and app settings | 3          | [profile.md](docs/api/profile.md)         |
| Health                   | 1          | outside `/api/v1`, outside the rate limit |

### The four rules that apply everywhere

Each is covered in the module guides, gathered here because they are what a
new client gets wrong first.

1. **Send `credentials: 'include'` on every request**, or the cookie never
   leaves the browser and everything is a 401.
2. **Send `X-Requested-With: salary-tracking` on every write**, or the answer
   is 403 `CSRF_FAILED` before the body is read.
3. **Money is a string with a currency** — `"1500.00"`, never `1500.0`. USD and
   KHR are reported side by side and never converted; there is no exchange rate
   anywhere in this API.
4. **"Today" and "this month" are the user's timezone**, worked out per request.
   Changing `timezone` in the profile re-buckets the whole history without
   editing a stored row.

### What is deliberately not here

So nobody builds a screen for it and finds out late.

- **No currency conversion**, by design (PLAN section 2).
- **No account deletion.** PLAN's scope table mentions it in neither column, so
  it is unspecified rather than refused. Worth deciding before anyone needs it.
- **No changing your email address.** Registration sets it and nothing moves it.
- **No backups of production**, decided 2026-12-18. If the Supabase project is
  lost, the data is lost.
- **No alerting beyond a failed workflow email** — see
  [docs/setup/monitoring.md](docs/setup/monitoring.md), which also lists what is
  not watched.

### Known before release

- A password-reset email has never actually been delivered; Nodemailer is only
  known to open a socket from the Workers runtime.
- PBKDF2's cost has not been re-measured on the edge; 20,000 iterations comes
  from a local measurement
  ([docs/setup/runtime-measurements.md](docs/setup/runtime-measurements.md)).
- A daily cron that silently stops firing would not be noticed — nothing watches
  for the absence of its log line.

The security review that produced that list is
[docs/setup/security-review.md](docs/setup/security-review.md).

### Added — Profile and app settings (`/api/v1/me`)

PLAN M10. Guide: [docs/api/profile.md](docs/api/profile.md). Test calls:
[docs/api/profile.http](docs/api/profile.http).

- `GET /me` — the signed-in user’s profile.
- `PATCH /me` — `fullName`, `defaultCurrency`, `language`, `timezone`,
  `darkMode`. Send only what changes; the answer is the whole profile.
- `PUT /me/password` — change the password. **204**, no body.

**`GET /me` is how you restore a session on page load.** 200 with the profile
means the cookie is still good; 401 means send the user to Log in. There was no
way to do this before — the profile only came back from register and login, so a
reload had nothing to ask. It is the same object those two return, and it costs
no database round trip: resolving the session read that row already.

### Changing `timezone` moves the history, and the UI must say so

This is the one field on the settings screen that changes what the user sees
everywhere else. An expense is stored as an **instant**; which calendar day and
which month it belongs to is worked out in the profile timezone every time it is
asked. So changing the timezone edits no stored row and re-buckets the whole
history.

A real example, now a test: an expense stored at `2026-09-30T17:30:00.000Z` is
`localDate: "2026-10-01"` in `Asia/Phnom_Penh` and `"2026-09-30"` in `Etc/UTC`.
After the change, `GET /expenses?month=2026-10` goes from one result to none and
`?month=2026-09` from none to one — so last month’s totals, the budget that month
is judged against, and whether an alert fired all move with it. `spentAt` is
untouched: the fact did not move, only the answer to "which day was that".

That is correct, not a bug. But **confirm a timezone change, do not auto-detect
it silently, and refresh every cached figure afterwards** — somebody on holiday
has not stopped living where they live.

### A password change signs out the other devices

`PUT /me/password` needs the **current** password, even though the request
already carries a valid session. A session proves the browser was signed in at
some point; it does not prove the person at the keyboard is the owner. An
unattended laptop, a borrowed phone and a stolen cookie all pass the session
check, and without this any of them could set a new password and own the account
outright.

A wrong current password is **401 `INVALID_CREDENTIALS`**, the same code and
message as a failed login. The route is rate limited per account even behind a
session, because it is the one endpoint that turns a session into a permanent
credential.

On success **every other session is revoked and the one that asked survives**.
Leaving the others alive would mean the new password changed nothing for the
only case that matters — a stolen cookie would keep working for its full thirty
days. Signing the user out of the app they are holding would teach them never to
change a password. Tell them what happened; `GET /auth/sessions` shows what is
left.

### The email address cannot be changed

Not a field on `PATCH /me`, so sending it is a 422. The address is the account’s
identity and the route a password reset takes, so moving it needs a
confirm-the-new-address flow v1 does not have (PLAN 10.1 lists five fields and
no more). Accepting a new address without that flow would let one typo lock
somebody out of their own account permanently. **Do not render a field for it.**

### Fixed — the Swagger site could not make a single write

No API behaviour changed. The **spec** was wrong, and in a way that made the
docs site useless for exactly the requests it is meant to help with.

Every request that changes data must carry `X-Requested-With: salary-tracking`
or it gets a 403 `CSRF_FAILED`. That was stated in the API description, and in
the auth module’s per-operation prose — but **the spec declared no header
parameters at all**, so Swagger UI rendered no field for it and could not send
it. Every `POST`, `PUT`, `PATCH` and `DELETE` tried from "Try it out", in any
module, came back 403. Prose is not something a client can send.

All 19 state-changing operations now declare the header as a **required**
parameter whose schema is a single-value enum, which is what makes Swagger UI
preselect the value. The requirement now appears on each operation where
somebody meets it, rather than only in the preamble. `GET`, `HEAD` and
`OPTIONS` deliberately do **not** declare it — `csrfGuard` lets them through,
and a parameter the server ignores is a lie the docs would be telling.

This went unnoticed from M2 to M9 because the `.http` files all carry the
header correctly and nothing checked the spec. `tests/openapi.test.ts` now does,
with no database: every mutating operation declares it, no safe one does, and
each declaration is required with the right value. Removing the header from one
operation fails the suite and names it.

**A write from the published docs site needs one more thing**, which is
infrastructure rather than code. `docs/site` is published to Cloudflare Pages,
so the browser sends that site as the `Origin`; the API only answers a CORS
preflight for the origins in `APP_ORIGIN`, and the CSRF check refuses any
other. Until the docs site’s own origin is added to `APP_ORIGIN` for the
environment being pointed at, a write from "Try it out" fails on the origin
check instead of the header. `APP_ORIGIN` already accepts a comma-separated
list. Reads need no preflight and work either way, and the `.http` files send
no `Origin` at all, which is why they work from anywhere. The Swagger page now
says so, where somebody hits it.

### Added — Alerts (`/api/v1/alert-settings`, `/api/v1/alerts/current`)

PLAN M9. Guide: [docs/api/alerts.md](docs/api/alerts.md). Test calls:
[docs/api/alerts.http](docs/api/alerts.http).

- `GET /alert-settings` — the daily-limit mode, the custom figures, which
  notifications are on and the monthly threshold. The row is created with the
  account, so this never 404s for a signed-in user.
- `PUT /alert-settings` — replaces the whole row.
- `GET /alerts/current?month=` — what has tripped, right now.

**An alert still carries no sentence.** Code, currency, figures, category —
and the UI writes the words, because a profile has a `language` and the API has
no business choosing Khmer phrasing. This was already true of the dashboard’s
`alerts`; M9 only gives it its own endpoint.

`GET /alerts/current` returns **the same list as the dashboard’s `alerts`**,
from the same evaluator over the same figures — the same functions, not a
second implementation that agrees today. Call the dashboard if you are building
the home screen; call this if you want a banner or a badge without the rest.
It is two queries rather than four, because it skips the expense lists.

### Three rules, two of them strict

| `code`              | Fires when                                                  | Switched by           |
| ------------------- | ----------------------------------------------------------- | --------------------- |
| `DAILY_OVER`        | `spentToday > dailyLimit`                                   | `notifyDailyOver`     |
| `CATEGORY_OVER`     | a category’s `amount > budget`, budget in the same currency | `notifyCategoryOver`  |
| `MONTHLY_THRESHOLD` | `spent >= monthlyThresholdPct %` of the month’s income      | the percentage itself |

The first two need the figure **passed**: spending exactly $120 of a $120
budget has not passed it. An alert that fires when you are level is one people
learn to ignore, and then they miss the one that mattered.
`MONTHLY_THRESHOLD` is the deliberate exception — `>=`, because its whole job is
to warn _before_ the money is gone.

Four things to build around:

- **A custom daily limit replaces the automatic one.** It does not cap it and
  does not add to it: a custom $40 on a month whose automatic figure is $38.70
  means $40. In `custom` mode a currency with no figure has `dailyLimit: null`
  and can never raise `DAILY_OVER`.
- **`monthlyThresholdPct` is one of 50, 80, 90, 100.** A free integer would let
  someone ask to be warned at 3 %, which fires on the first coffee of the month.
  100 is how to be told only once the income is spent; the rule cannot be
  switched off.
- **Switching a rule off hides the alert, not the figures.** `overBudget` stays
  true and the bar can still be red; only the alert goes away.
- **`DAILY_OVER` can only fire for the current month**, because `spentToday` is
  `"0.00"` in any other. `isCurrentMonth` is in the response so you can tell
  "not over today" from "that question does not apply".

**Nothing is stored.** No alerts table, no read state, no dismissal. Fix the
overspend and the alert disappears by itself; until then the same alert comes
back on every call. Email, SMS, Telegram and push delivery are out of scope for
v1 (PLAN section 2).

### Changed — one source for the month’s figures

Internal, no API change. The per-currency arithmetic of PLAN section 6 —
`income`, `spent`, `remaining`, `spentToday`, `dailyLimit`, `safePerDay`, and
resolving each category’s budget to the block’s own currency — moved out of the
dashboard into `src/modules/summary/month-figures.ts`, which the dashboard and
`/alerts/current` now both read.

It had to move: otherwise `/alerts/current` either assembles an entire home
screen to find out whether a budget is over, or keeps a second copy of "what is
this category’s budget in this currency" — and a second copy is how a banner and
the screen behind it end up disagreeing in front of a user. The dashboard’s
responses are byte-for-byte what they were; its 45 tests pass unchanged.

### Added — Reports (`/api/v1/reports/*`)

PLAN M8. Guide: [docs/api/reports.md](docs/api/reports.md). Test calls:
[docs/api/reports.http](docs/api/reports.http).

- `GET /reports/monthly?month=` — a day-by-day series for the month and each
  category set beside what it was the month before, per currency.
- `GET /reports/history?months=&endingWith=` — income, spending and remaining
  per month. Six months by default, 24 at most.
- `GET /reports/export?month=&categoryId=&currency=&q=` — the rows as CSV.

Three things in `/reports/monthly` that decide how the charts are built:

- **`byDay` is the whole month**, in order, including days with nothing spent.
  No client has to fill gaps or work out how long February is.
- **`overLimit` is computed server-side** per day, so a bar drawn red and a
  figure read as over cannot disagree about the rounding.
- **`byCategory` includes categories spent in _either_ month.** One used last
  month and not this one arrives with `amount: "0.00"` and a negative
  `change` — "you stopped spending on this" is the most useful thing a
  comparison can say, and a list built from this month alone cannot say it.

`changePct` is `null` when the previous month was zero. Up from nothing is not
up 100 % and not up ∞ %; it has no percentage, and the UI should say "new".

In `/reports/history`, **`months` is the x axis**: every currency block has one
entry per month in that list, in that order, with no gaps. Zip by index.

### The CSV export is a file, not an envelope

`GET /reports/export` is the one documented exception to `{ "data": ... }`. It
answers `text/csv; charset=utf-8` with a `Content-Disposition` filename (which
is in `Access-Control-Expose-Headers`, so a browser client can read it) and
`Cache-Control: no-store`.

Four decisions worth knowing before you parse or style it:

- **Two amount columns — `amount_usd` and `amount_khr` — not one amount beside
  a currency.** Somebody will select a column and total it. With a single
  column that total silently adds dollars to riel, which is the one thing this
  app refuses to do. Split in two, a mixed total is not expressible.
- **`date` and `time` are both the user’s local clock**, from the same
  timezone shift. A `time` read off the UTC instant would say `05:00` beside a
  `date` of `2026-12-03` for money spent at noon in Phnom Penh.
- **The file opens with a UTF-8 byte-order mark**, so Excel on Windows reads a
  Khmer category name as Khmer. Rows end CRLF, per RFC 4180. Note that
  `fetch()`'s `response.text()` strips the mark; read `arrayBuffer()` to see it.
- **Text a person wrote that begins `=`, `+`, `-`, `@`, tab or CR is prefixed
  with a single quote**, so a name like `=HYPERLINK(...)` opens as text rather
  than as a live link. Dates and amounts are deliberately _not_ prefixed —
  that would turn a number the spreadsheet can add into text it cannot.

An export the filters match more than **10,000** rows of is refused with a 422
naming the limit, rather than truncated. A short file that looks complete is
worse than no file: somebody totals it and files the total.

### Added — `localTime` on every expense

`GET /expenses`, `POST /expenses` and friends now return `localTime` — `HH:MM`
on the user’s own clock — alongside `localDate`. Same timezone shift, not
truncated to the day, so the two can never name different moments. Clients that
format `spentAt` themselves can ignore it; a CSV generated on the server
cannot, which is why it is part of the contract rather than assembled in the
exporter.

Additive: no existing field changed.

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
