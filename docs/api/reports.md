# Reports

**Audience:** the UI developer building the reports screen — the month chart,
the category comparison, the months-in-a-row chart — and anyone wiring up the
"export to spreadsheet" button.

Base URL: `{{host}}/api/v1`. Needs a session cookie — see
[auth.md](./auth.md).

---

## 1. Read this first: three endpoints, three questions

| Endpoint           | The question it answers                                      |
| ------------------ | ------------------------------------------------------------ |
| `/reports/monthly` | **How did this month go?** Day by day, category by category. |
| `/reports/history` | **How do the months compare?** Six months by default.        |
| `/reports/export`  | **Give me the rows.** A CSV file, not JSON.                  |

All three read the same `monthly_summary()` the
[dashboard](./dashboard.md) reads, inside a **REPEATABLE READ** transaction, so
a total on the reports screen and the same total on the home screen cannot
disagree — and cannot change halfway through being assembled.

Everything is **per currency** and nothing is ever added across currencies.

With no `month`, you get the month **the user** is in, from the `timezone` on
their profile — not the server's month.

---

## 2. `GET /reports/monthly`

```
GET /reports/monthly?month=2026-12
```

`month` is optional. The response carries `previousMonth` so the client never
has to work out that the month before January is last year's December.

### `byDay` has every day, including the empty ones

```json
{ "date": "2026-12-03", "amount": "95.40", "count": 1, "overLimit": true }
```

The array is the **whole month**, in order, 28 to 31 entries. Days with nothing
spent are `"0.00"` with `count: 0`.

A chart needs a point for every day. If the API returned only the days with
spending, every client would have to fill the gaps itself — and the first one
to try it in February would get it wrong. The server knows how many days the
month has; it fills them.

### `overLimit` is computed here, not in the chart

`overLimit` is `amount > dailyLimit` for that day — `false` when there is no
income and so no limit. It is in the response rather than left to the client so
that a bar drawn red and a figure read as over cannot disagree about the
rounding. `dailyLimit` is on the currency block, and is the same `income ÷
daysInMonth`, rounded down, the dashboard uses.

### `byCategory` sets this month beside last month

```json
{
  "categoryId": "14ed940c-f7e1-4b11-af9b-581a16d402a0",
  "name": "Food",
  "color": "#ef4444",
  "amount": "133.95",
  "count": 2,
  "previousAmount": "120.00",
  "change": "13.95",
  "changePct": 12,
  "budget": "120.00",
  "overBudget": true
}
```

- `change` is `amount − previousAmount`, negative when less was spent.
- `changePct` is that change as **whole per cent**, rounded to nearest.
- Largest first, by **this** month's amount.

**A category appears when it was spent in either month.** One used last month
and not this one comes back with `amount: "0.00"` and a negative `change`.
Dropping it would hide the single most useful thing a comparison can say —
"you stopped spending on this" — and a list built from this month alone could
never show it.

### `changePct` is `null`, not a big number, when last month was zero

Spending 82,000៛ on food in a month where you spent none is not "up 100 %" and
it is not "up ∞ %". It is **up from nothing**, which has no percentage. The
field is `null` and the UI should say "new" or show the figure alone.

### A budget in another currency reads as `null`

Food's `budget` is `"120.00"` in the USD block and `null` in the KHR block,
because the budget is in dollars. `overBudget` is `false` there for the same
reason — a $120 budget says nothing about riel.

---

## 3. A whole monthly response

The account below earns $1,200 and 2,000,000៛ a month, has a $120 food budget,
and spent $120 on food and $50 on transport in November.

```json
{
  "data": {
    "month": "2026-12",
    "previousMonth": "2026-11",
    "daysInMonth": 31,
    "currencies": [
      {
        "currency": "USD",
        "income": "1200.00",
        "spent": "158.95",
        "previousSpent": "170.00",
        "dailyLimit": "38.70",
        "expenseCount": 3,
        "byDay": [
          { "date": "2026-12-01", "amount": "0.00", "count": 0, "overLimit": false },
          { "date": "2026-12-02", "amount": "0.00", "count": 0, "overLimit": false },
          { "date": "2026-12-03", "amount": "95.40", "count": 1, "overLimit": true },
          "… 2026-12-04 to 2026-12-07, all zero …",
          { "date": "2026-12-08", "amount": "25.00", "count": 1, "overLimit": false },
          "… 2026-12-09 and 2026-12-10, zero …",
          { "date": "2026-12-11", "amount": "38.55", "count": 1, "overLimit": false },
          "… 2026-12-12 to 2026-12-31, all zero …"
        ],
        "byCategory": [
          {
            "categoryId": "14ed940c-f7e1-4b11-af9b-581a16d402a0",
            "name": "Food",
            "color": "#ef4444",
            "amount": "133.95",
            "count": 2,
            "previousAmount": "120.00",
            "change": "13.95",
            "changePct": 12,
            "budget": "120.00",
            "overBudget": true
          },
          {
            "categoryId": "788f4b53-602d-4281-80ed-beb8d82286a9",
            "name": "Transport",
            "color": "#f59e0b",
            "amount": "25.00",
            "count": 1,
            "previousAmount": "50.00",
            "change": "-25.00",
            "changePct": -50,
            "budget": null,
            "overBudget": false
          }
        ]
      },
      {
        "currency": "KHR",
        "income": "2000000",
        "spent": "82000",
        "previousSpent": "0",
        "dailyLimit": "64516",
        "expenseCount": 1,
        "byDay": ["… 31 days, one of them 2026-12-05 at 82000 …"],
        "byCategory": [
          {
            "categoryId": "14ed940c-f7e1-4b11-af9b-581a16d402a0",
            "name": "Food",
            "color": "#ef4444",
            "amount": "82000",
            "count": 1,
            "previousAmount": "0",
            "change": "82000",
            "changePct": null,
            "budget": null,
            "overBudget": false
          }
        ]
      }
    ]
  }
}
```

The strings in the `byDay` arrays above stand in for entries left out to keep
the example readable; the real response has no strings in them.

Note `95.40 > 38.70`, so 3 December is `overLimit: true` while 11 December at
`38.55` — fifteen cents under — is not.

---

## 4. `GET /reports/history`

```
GET /reports/history?months=3&endingWith=2026-12
```

| Parameter    | Default              | Notes                              |
| ------------ | -------------------- | ---------------------------------- |
| `months`     | `6` (PLAN section 7) | 1 to 24. More is a 422.            |
| `endingWith` | the user's month     | The **last** month, not the first. |

```json
{
  "data": {
    "months": ["2026-10", "2026-11", "2026-12"],
    "currencies": [
      {
        "currency": "USD",
        "months": [
          {
            "month": "2026-10",
            "income": "1200.00",
            "spent": "0.00",
            "remaining": "1200.00",
            "expenseCount": 0
          },
          {
            "month": "2026-11",
            "income": "1200.00",
            "spent": "170.00",
            "remaining": "1030.00",
            "expenseCount": 2
          },
          {
            "month": "2026-12",
            "income": "1200.00",
            "spent": "158.95",
            "remaining": "1041.05",
            "expenseCount": 3
          }
        ]
      },
      {
        "currency": "KHR",
        "months": [
          {
            "month": "2026-10",
            "income": "2000000",
            "spent": "0",
            "remaining": "2000000",
            "expenseCount": 0
          },
          {
            "month": "2026-11",
            "income": "2000000",
            "spent": "0",
            "remaining": "2000000",
            "expenseCount": 0
          },
          {
            "month": "2026-12",
            "income": "2000000",
            "spent": "82000",
            "remaining": "1918000",
            "expenseCount": 1
          }
        ]
      }
    ]
  }
}
```

**`months` is the x axis.** Every currency block has one entry per month in
that list, in that order, with no gaps — a month with no activity is there with
zeroes rather than missing. Index `i` in any block is month `i`; a chart can
zip the arrays without matching on dates.

October shows `income: "1200.00"` even though nothing was spent, because income
comes from the `income-settings` default and that default applies to every
month until something overrides it. `remaining` is `income − spent`, and `null`
when there is no income at all.

The whole series is **one database round trip**, not one per month.

---

## 5. `GET /reports/export` — the CSV

```
GET /reports/export?month=2026-12
```

The one endpoint in the API that does **not** answer with `{ "data": ... }`.
It answers with a file:

```
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="salary-tracking-2026-12.csv"
Cache-Control: no-store
```

With no `month` the filename is `salary-tracking-all.csv`. `Content-Disposition`
is in `Access-Control-Expose-Headers`, so a browser client can read the filename
the server chose instead of inventing one.

### Filters

Same as [`GET /expenses`](./expenses.md), minus the paging: `month`,
`categoryId`, `currency`, `q`. The export is most useful as "give me the rows I
am looking at", and sharing one filter type with the list means the two can
never disagree about what matches. Rows come **oldest first** — a statement
reads forwards, unlike a screen.

`format` accepts only `csv`. `format=xlsx` is a 422 rather than a silently
ignored parameter.

### The columns

| Column           | What it holds                                                      |
| ---------------- | ------------------------------------------------------------------ |
| `date`           | `localDate` — the day **where the user was**, not UTC.             |
| `time`           | `localTime` — `HH:MM` on their own clock, same timezone as `date`. |
| `category`       | The category name as it was at export time.                        |
| `name`           | What the user typed.                                               |
| `payment_method` | `cash`, `card`, `bank` or `other`.                                 |
| `note`           | The note, or empty.                                                |
| `amount_usd`     | The amount, if the row is in dollars. Otherwise empty.             |
| `amount_khr`     | The amount, if the row is in riel. Otherwise empty.                |
| `recurring`      | `yes` if the monthly job created it, `no` if it was typed in.      |

```
date,time,category,name,payment_method,note,amount_usd,amount_khr,recurring
2026-12-03,12:00,Food,Groceries,cash,,95.40,,no
2026-12-05,12:00,Food,Market,cash,,,82000,no
2026-12-08,12:00,Transport,Bus pass,cash,,25.00,,no
2026-12-11,12:00,Food,Dinner out,cash,,38.55,,no
```

### Two amount columns, not an amount and a currency

The point of this file is that somebody opens it and selects a column to total
it. With one amount column beside a currency column, that total silently adds
dollars to riel — the one thing this whole app refuses to do, undone by the
export. Split in two, every column sums correctly and a mixed total is not
expressible. Which currency a row is in is whichever column is filled; exactly
one of the two always is.

### `date` and `time` are both local

An expense is stored as an instant. `date` is the day that instant falls on in
the user's timezone and `time` is the clock reading from that same timezone —
the same shift, not truncated. A `time` taken from the UTC instant would read
`05:00` beside a `date` of `2026-12-03`: two columns in two timezones, in a
file an accountant reads. Both come from the database, from the same expression
`localDate` and `localTime` come from.

### It starts with a byte-order mark

The file opens with `EF BB BF`. Without it, Excel on Windows reads a UTF-8 CSV
as the system code page and a Khmer category name arrives as mojibake. Rows end
`\r\n`, including the last one, per RFC 4180.

If you fetch this file with `fetch()`, note that `response.text()` **strips**
the mark during UTF-8 decoding — read `arrayBuffer()` if you need to check it
is there.

### A name a spreadsheet would run is defused

A value a person wrote that begins `=`, `+`, `-`, `@`, tab or carriage return
is prefixed with a single quote, so a cell reading
`=HYPERLINK("http://evil.example","Click")` opens as text rather than as a live
link in whoever's spreadsheet. The guard is applied to the three columns a
person writes — `category`, `name`, `note` — and **not** to dates and amounts,
because prefixing those would turn a number the spreadsheet can add into text
it cannot.

### At most 10,000 rows

An export the filters match more than 10,000 rows of is **refused**, with a 422
naming the limit, rather than quietly truncated to the first 10,000:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "That export is too large.",
    "details": [
      {
        "field": "month",
        "issue": "would export 24310 rows; an export holds at most 10000. Add a month, a category or a search and export it in parts."
      }
    ]
  }
}
```

A short file that looks complete is worse than no file: somebody totals it and
files the total.

---

## 6. Rules worth knowing

1. **`byDay` is already complete.** Do not fill gaps or compute month length on
   the client.
2. **`changePct: null` means "up from nothing".** Not zero, not 100.
3. **A category with `amount: "0.00"` is not a bug** — it is one that was spent
   in the previous month.
4. **Never add currency blocks together.** There is no combined total.
5. **`months` in the history is the x axis**; zip by index, not by date.
6. **The export is a file, not an envelope.** Do not try to parse it as JSON,
   and read the filename from `Content-Disposition`.
7. **`localDate`/`localTime`, never `spentAt.slice()`.** The API already did the
   timezone arithmetic; see [expenses.md](./expenses.md) section 2.

---

## 7. Try it

- **REST Client:** [`reports.http`](./reports.http) — builds two months, then
  reads all three endpoints.
- **Swagger UI:** the staging docs site.

---

## 8. Not in this module

The alert rules, their settings and the alert list live in
[alerts.md](./alerts.md) (`/alert-settings`, `/alerts/current`); the dashboard
carries the same list in its own response. PDF export is explicitly out of
scope (PLAN section 2).
