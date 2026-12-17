# Spending

**Audience:** the UI developer building the Add spending screen, the spending
list with its filters and search, and the Repeats screen.

Base URL: `{{host}}/api/v1`. Every endpoint needs a session cookie, and anything
that changes data needs `X-Requested-With: salary-tracking` — see
[auth.md](./auth.md).

---

## 1. Read this first: one expense, one currency

> **An expense carries one amount in one currency, as flat fields. Income
> carries a list.**

That difference is deliberate and it is the first thing to get right.

[Income](./income.md) nests and lists because income genuinely is several
amounts at once: somebody paid in both currencies has a dollar figure _and_ a
riel figure for the same month, and both are true. A purchase is one amount. So
an expense is:

```json
{ "currency": "USD", "amount": "4.75" }
```

and never `{ "amounts": [...] }`. A list would invite "this coffee cost \$2 and
8,000 riel", which is either two expenses or a currency conversion — and
conversion is out of scope for this app, permanently.

Two consequences the UI has to carry:

- **Totals are per currency.** `$635.25` and `122,000៛` sit side by side; they
  are never added, and there is no combined figure to ask for.
- **`?currency=` is a filter, not a total.** A list mixing both currencies
  cannot carry a meaningful sum, so a screen showing "December: \$635.25" asks
  for the dollars alone.

### Zero is refused

`422`, not a rounding. On income, "I earned nothing in dollars this month" is a
fact worth recording. An expense of nothing is not an expense — it is a
mis-tap. The database agrees (`amount > 0`), so this cannot slip past.

| Sent                    | Answer                                             |
| ----------------------- | -------------------------------------------------- |
| `"0"` or `"0.00"`       | 422 — `amount: must be greater than zero`          |
| `"-12.50"`              | 422 — `amount: must be greater than zero`          |
| `"1000.50"` as KHR      | 422 — `amount: must be a whole number of riel`     |
| `"12.345"` as USD       | 422 — `amount: must have at most 2 decimal places` |
| `"$12.50"` or `"1,200"` | 422 — no symbols, no separators                    |
| `"4.5"` as USD          | 201 — stored and returned as `"4.50"`              |
| `"12000"` as KHR        | 201 — returned as `"12000"`, no decimals           |

---

## 2. Read this second: `spentAt`, `localDate` and `localTime`

An expense has two time fields and they answer different questions.

- **`spentAt`** is an **instant** — `2026-12-22T16:59:00.000Z`. It is the fact.
- **`localDate`** is the calendar day that instant falls on **where the user
  is**, from the `timezone` on their profile — `2026-12-22`. It is the fact read
  from somewhere.
- **`localTime`** is the clock reading from that same somewhere — `23:59`. It is
  the same shift as `localDate`, just not truncated to the day, so the two can
  never name different moments. Clients that format `spentAt` themselves can
  ignore it; the CSV export cannot, so it is part of the contract.

Phnom Penh is UTC+7, so these two instants are **two minutes apart** and belong
to different days:

| `spentAt`                  | In Phnom Penh | `localDate`  |
| -------------------------- | ------------- | ------------ |
| `2026-12-22T16:59:00.000Z` | 22 Dec, 23:59 | `2026-12-22` |
| `2026-12-22T17:01:00.000Z` | 23 Dec, 00:01 | `2026-12-23` |

At the end of a month they belong to different **months**, which is what
`?month=` has to get right:

| `spentAt`                  | In Phnom Penh | `?month=2026-12` |
| -------------------------- | ------------- | ---------------- |
| `2026-11-30T16:59:00.000Z` | 30 Nov, 23:59 | not included     |
| `2026-11-30T17:01:00.000Z` | 1 Dec, 00:01  | included         |

**Group by `localDate`, never by slicing `spentAt`.** `spentAt.slice(0, 10)`
gives the UTC day, which is wrong for seven hours out of every twenty-four. The
API computes `localDate` with the same database function the reports bucket by,
so a day in the list and a day in a chart cannot disagree.

`spentAt` is optional on create: left out, it is now. Send an ISO 8601 instant
_with an offset_ to backdate one.

---

## 3. Endpoints — spending

### GET /expenses

```json
{
  "data": [
    {
      "id": "b6f8e8f4-0b2e-4f3a-9a2a-2f9e1b6f0c11",
      "name": "Coffee and a croissant",
      "currency": "USD",
      "amount": "4.75",
      "spentAt": "2026-12-17T10:30:00.000Z",
      "localDate": "2026-12-17",
      "localTime": "17:30",
      "paymentMethod": "cash",
      "note": null,
      "category": {
        "id": "26e5309e-4cb0-4439-9d43-51ff2215b530",
        "name": "Food",
        "color": "#ef4444",
        "archived": false
      },
      "recurringId": null,
      "createdAt": "2026-12-17T10:30:02.000Z",
      "updatedAt": "2026-12-17T10:30:02.000Z"
    }
  ],
  "meta": { "page": 1, "pageSize": 20, "total": 46 }
}
```

The category is inlined, so a list needs no second request to draw its colours.
`recurringId` is the repeat that created it, or `null` for anything entered by
hand.

#### Filters

All optional, all combine. With none, the whole history comes back newest first.

| Query                                | Means                                      |
| ------------------------------------ | ------------------------------------------ |
| `?month=2026-12`                     | December as the **user's** calendar has it |
| `?categoryId=26e5309e-…`             | One category — archived ones included      |
| `?currency=USD`                      | Dollars only                               |
| `?q=coffee`                          | Name contains "coffee", case-insensitively |
| `?month=2026-12&categoryId=…&q=taxi` | All three at once                          |

`q` matches anywhere in the name and is backed by a trigram index, so it stays
fast as the history grows. `%` and `_` are searched as themselves, not as
wildcards.

An **unknown parameter is a 422**, not ignored. A typo in a filter name that
quietly returned everything would look like "the filter is broken", which is
much harder to notice.

#### Sort

One parameter; a leading `-` is descending.

| `?sort=`                   | Order                                          |
| -------------------------- | ---------------------------------------------- |
| `-spentAt`                 | Newest first — **the default**                 |
| `spentAt`                  | Oldest first                                   |
| `-amount` / `amount`       | Largest / smallest first                       |
| `name` / `-name`           | By name, case-insensitively                    |
| `createdAt` / `-createdAt` | When it was **entered**, not when it was spent |

Anything else is a 422; there is no free-text `order by`.

> Sorting by `amount` across both currencies puts 5,000៛ above \$100, which
> means nothing. Pair it with `?currency=`.

Every sort ends with the id as a tiebreaker, so paging through rows that share a
timestamp never repeats or skips one.

#### Pagination

`page` from 1, `pageSize` 1–100 (default 20). Over 100 is a 422.

`meta.total` is **how many rows the filters match**, not how many are on this
page — it comes from the same query, so it cannot disagree with the rows.

### POST /expenses

```json
{
  "categoryId": "26e5309e-4cb0-4439-9d43-51ff2215b530",
  "name": "Coffee and a croissant",
  "currency": "USD",
  "amount": "4.75",
  "spentAt": "2026-12-17T10:30:00.000Z",
  "paymentMethod": "cash",
  "note": "with Dara"
}
```

Only `categoryId`, `name`, `currency` and `amount` are required.
`paymentMethod` defaults to `cash`; `spentAt` defaults to now; `note` may be
omitted or `null`.

201 with the stored expense. Errors:

| Status | When                                                             |
| ------ | ---------------------------------------------------------------- |
| 404    | No such category — including another user's                      |
| 409    | The category is **archived** (`details[0].field = "categoryId"`) |
| 422    | A value is not acceptable — see section 1                        |

### GET /expenses/{id}

200, or **404** for another user's expense. Not 403: row-level security removed
it before any code here ran, so "not yours" and "not there" are the same answer
and neither confirms the id exists.

### PATCH /expenses/{id}

A field left out is unchanged. `note: null` clears the note.

> **`currency` and `amount` must be sent together.**

Changing the currency alone would reinterpret `"4.75"` as 4.75 riel, and an
amount with no currency cannot be checked — `"1000.50"` is fine in dollars and
meaningless in riel. One without the other is a 422:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "details": [
      {
        "field": "currency",
        "issue": "send amount and currency together, so the amount can be checked against it"
      }
    ]
  }
}
```

An empty body is also a 422 — say what to change.

### DELETE /expenses/{id}

**204, and it is actually gone.** This is the opposite of
[`DELETE /categories/{id}`](./categories.md), and worth being clear about:

- A **category** is archived because old reports still have to name it.
- An **expense** _is_ the history. Removing one says it never happened — a
  duplicate, or a mistake. Nothing points at it afterwards.

A second DELETE is a 404.

---

## 4. Endpoints — monthly repeats

A repeat is a **rule**, not spending. It says "rent, \$300, the 1st", and a job
running once a day turns it into an ordinary expense once a month. The expense
it creates carries `recurringId`, so the UI can mark it "automatic"; editing or
deleting that expense afterwards works like any other.

### GET /recurring-expenses

```json
{
  "data": [
    {
      "id": "0c9d2f5e-7b1a-4d8c-9f3b-1a2b3c4d5e6f",
      "name": "Rent",
      "currency": "USD",
      "amount": "300.00",
      "dayOfMonth": 1,
      "paymentMethod": "bank",
      "active": true,
      "lastRunMonth": "2026-12",
      "nextRunOn": "2027-01-01",
      "category": {
        "id": "…",
        "name": "Housing",
        "color": "#3b82f6",
        "archived": false
      },
      "createdAt": "2026-11-02T04:00:00.000Z",
      "updatedAt": "2026-11-02T04:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "pageSize": 1, "total": 1 }
}
```

Ordered by day of month, then name. **Unpaginated** — a person has a handful of
repeats, not hundreds. `meta` is still there so the envelope matches every other
list.

`?active=true` or `?active=false` narrows it. **Paused repeats are included by
default**, unlike archived categories: a paused repeat is still on the user's
list of repeats — that is the point of pausing rather than deleting — so hiding
it would make it unreachable from the screen that manages it.

Two derived fields do the UI's arithmetic for it:

- **`lastRunMonth`** — the month this last created an expense for, or `null`.
- **`nextRunOn`** — the date the next expense will be **dated**, or `null` while
  paused. Worked out from the same condition the job uses.

### POST /recurring-expenses

```json
{
  "categoryId": "…",
  "name": "Rent",
  "currency": "USD",
  "amount": "300.00",
  "dayOfMonth": 1,
  "paymentMethod": "bank",
  "active": true
}
```

`dayOfMonth` is **1–28**, so every repeat lands in every month. "The 31st, or
the last day if there isn't one" is a rule nobody asked for and two people would
implement differently — the same line `payday` takes.

> **A new repeat never back-fills a day that has already arrived.**

Created on the 17th for the 1st — or for the 17th — the first expense it creates
is _next_ month's, and `nextRunOn` says so. Otherwise setting up five repeats
mid-month would produce five backdated entries the next morning, some of which
the user had already logged by hand. Logging this month's instance by hand is
one action; un-logging a surprise one is several.

Same money rules as an expense. `categoryId` must be the user's own and not
archived.

### PATCH /recurring-expenses/{id}

`active: false` pauses it: the rule is kept, nothing is created, `nextRunOn`
becomes `null`. `active: true` resumes it.

> **An edit never touches `lastRunMonth`.**

So an edit cannot make this month happen twice or be skipped. Moving the day
from the 1st to the 20th after this month has already run means the 20th applies
from _next_ month — the only answer that neither duplicates nor loses a month.

Expenses already created are not changed. They are ordinary expenses now; edit
them through `/expenses` if a past month needs correcting.

### DELETE /recurring-expenses/{id}

204. The expenses it already created **stay**, with their `recurringId` set to
     `null` — the rule is gone, the spending happened.

To stop a repeat while keeping the rule, PATCH `active: false` instead.

---

## 5. The job that creates repeats

It runs **once a day** as a Cloudflare Cron Trigger, and it is **safe to run
twice**. That is not a politeness: the trigger can fire twice, Cloudflare can
retry it, and in development anyone can fire it by hand.

The guarantee is in the database, not in JavaScript. Each repeat is _claimed_ by
an UPDATE whose `WHERE` still requires `last_run_month` to be behind the current
month; a second run updates zero rows and inserts nothing, and two runs at the
same instant serialise on the row lock.

What it creates:

- dated the day the repeat names, **at midday in the user's own timezone** —
  midday rather than midnight because midnight sits exactly on the day boundary,
  where a timezone rule change could move the row into the day before or after;
- with the repeat's name, amount, currency, category and payment method;
- with `recurringId` pointing back at the repeat.

"This month" and "today" are each user's own, from their profile timezone, so a
repeat on the 1st is created for someone in Phnom Penh seven hours before
someone in London.

A repeat whose day has already passed this month **is** back-filled on the next
run — that is what makes a missed night harmless. The exception is a repeat
created today; see section 4.

---

## 6. Rules worth knowing before you build the screen

1. **Group by `localDate`, never `spentAt.slice(0, 10)`.** Section 2.
2. **Never add USD and KHR.** There is no combined total, and there never will
   be.
3. **Send `currency` with every `amount`.** On create and on patch.
4. **Archived categories refuse new spending** with a 409, so the picker should
   leave them out — `GET /categories` already does.
5. **`meta.total` is the filtered count.** Use it for the pager, not
   `data.length`.
6. **An expense created by a repeat is an ordinary expense.** It can be edited
   or deleted; doing so does not change the repeat.
7. **Deleting an expense is permanent.** Confirm it in the UI; there is no
   undo and no archive.

---

## 7. Try it

- **REST Client:** [`expenses.http`](./expenses.http) — requests 10–13 walk
  through the 23:59 / 00:01 boundary, and 14–18 through a repeat.
- **Swagger UI:** the staging docs site.

---

## 8. Not in this module

The totals and the "safe to spend per day" figure are M7; the monthly report and
its CSV are M8; over-budget and over-daily-limit alerts are M9.
