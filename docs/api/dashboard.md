# Dashboard

**Audience:** the UI developer building the home screen — the one with the
totals, the "safe to spend" figure, the category bars and the alert banners.

Base URL: `{{host}}/api/v1`. Needs a session cookie — see
[auth.md](./auth.md).

---

## 1. Read this first: one request, one instant

`GET /dashboard?month=2026-12` answers the whole screen.

Everything in it could be assembled from [`/income/{month}`](./income.md),
[`/categories`](./categories.md), [`/expenses?month=`](./expenses.md) and the
alerts — four round trips, on a phone, over mobile data, and four chances for
the pieces to disagree because an expense was logged between the second request
and the third.

This endpoint is answered inside a single **REPEATABLE READ** transaction, so
every figure comes from the same instant. `spent` always matches the list
beneath it, and `income − spent` always equals `remaining`. Build the screen
from this one call.

With no `month`, you get the month **the user** is in, worked out from the
`timezone` on their profile. On the 1st of a month that can differ from the
server's month by seven hours, which is exactly the sort of bug this avoids.

---

## 2. Read this second: every formula

All per currency, and **never added across currencies**.

| Field        | How it is worked out                                                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `income`     | The `monthly-incomes` entry for this month and currency if there is one, the `income-settings` default otherwise. `null` when neither — **not** zero. |
| `spent`      | The sum of this month's expenses in this currency.                                                                                                    |
| `remaining`  | `income − spent`. May be negative. `null` when there is no income.                                                                                    |
| `spentToday` | Spent on **today's** date where the user is. `"0.00"` for any month that is not the current one.                                                      |
| `dailyLimit` | `auto`: `income ÷ daysInMonth`, rounded down. `custom`: the figure the user set for this currency. `null` when there is neither.                      |
| `safePerDay` | `remaining ÷ daysRemaining`, rounded down, floored at zero. `null` when there is no income, or the month has no days left.                            |
| `overBudget` | Per category: `amount > budget`, where the budget is in this block's currency.                                                                        |

### Rounding is always down

Every one of these is an allowance. Rounding $11.295 **up** to $11.30 tells
someone they may spend a cent they do not have — thirty-one times over the
month. PLAN section 6 rounds the same way in its own example: $350 over 31 days
is $11.29.

Riel rounds down to a **whole riel**, because there is no such thing as a tenth
of a riel: 2,000,000៛ ÷ 31 is 64,516៛.

### `dailyLimit` and `safePerDay` are different questions

- **`dailyLimit`** — "what is one day's share of this month?" It does not move
  as the month goes on. `1200 ÷ 31 = 38.70`.
- **`safePerDay`** — "given what I have already spent, what can I still spend
  each day?" It moves every time money is spent. With $1,066.05 left and 15 days
  to go, `71.07`.

Show both, or show `safePerDay` and keep `dailyLimit` for the alert. They answer
different things and a screen showing only one of them will get asked for the
other.

### `safePerDay` is floored at zero, not negative

Having overspent, `"0.00"` is the answer a person can act on. `-$5.00 per day`
is arithmetic nobody can do anything with.

---

## 3. `daysRemaining`

Days left in the month **including today** — the divisor of `safePerDay`.

| Month asked for | `daysRemaining`                                    | `safePerDay`                                  |
| --------------- | -------------------------------------------------- | --------------------------------------------- |
| The current one | Today to the end, inclusive. On 17 December, `15`. | A figure                                      |
| A past one      | `0`                                                | `null` — no days left to spread anything over |
| A future one    | Every day of it                                    | A figure                                      |

`isCurrentMonth` tells you which case you are in without comparing dates
yourself, and `today` is the user's own date so the UI need not work it out
either.

---

## 4. Which currency blocks appear

> A block appears when the user **has income in that currency, or has spent in
> it.**

| Situation                                 | USD block | KHR block                |
| ----------------------------------------- | --------- | ------------------------ |
| Paid in dollars, spends in dollars        | yes       | no                       |
| Paid in both                              | yes       | yes                      |
| Paid in dollars, bought one thing in riel | yes       | **yes** — `income: null` |
| A brand-new account, nothing set up       | no        | no                       |

The third row is the one to notice. Real money went somewhere, so hiding it
would be a bug — but there is no income to measure it against, so `income`,
`remaining`, `dailyLimit` and `safePerDay` are all `null`. Show the spending;
show no progress bar.

The last row means `currencies: []`. The rest of the response is still there, so
the screen has a month, a date and a day count to draw — show the "set up your
income" state rather than an error.

---

## 5. Alerts

```json
{
  "code": "CATEGORY_OVER",
  "currency": "USD",
  "limit": "120.00",
  "actual": "133.95",
  "categoryId": "26e5309e-4cb0-4439-9d43-51ff2215b530",
  "categoryName": "Food",
  "thresholdPct": null
}
```

| `code`              | Fires when                                  | Setting               |
| ------------------- | ------------------------------------------- | --------------------- |
| `DAILY_OVER`        | `spentToday > dailyLimit`                   | `notifyDailyOver`     |
| `CATEGORY_OVER`     | A category's `amount > budget`              | `notifyCategoryOver`  |
| `MONTHLY_THRESHOLD` | `spent >= monthlyThresholdPct%` of `income` | `monthlyThresholdPct` |

One per currency and per category, so two categories over budget are two alerts.

### Strictly over, except the threshold

The first two fire **strictly** over. Spending exactly $120 of a $120 budget has
not passed it, and an alert that fires when you are level is one people learn to
ignore — and then it is useless the once it matters.

`MONTHLY_THRESHOLD` is the deliberate exception: it fires at **reached**,
because its whole job is to warn _before_ the money is gone. At 80 % of $1,200 it
fires on the $960th dollar, not the $961st.

### An alert carries no sentence

It gives the code, the currency, the figures and the category — and **the UI
writes the words**. A profile carries `language: en | km`, so any English the API
invented would be thrown away for half the users, and a Khmer translation of a
sentence the server chose is worse than a Khmer sentence the UI chose.

Suggested wording, to adapt:

| `code`              | English                                                       |
| ------------------- | ------------------------------------------------------------- |
| `DAILY_OVER`        | "You've spent {actual} today, over your {limit} daily limit." |
| `CATEGORY_OVER`     | "{categoryName} is at {actual} of its {limit} budget."        |
| `MONTHLY_THRESHOLD` | "You've used {thresholdPct}% of this month's income."         |

### Nothing is stored

An alert is derived on the way out, from the figures as they are right now.
There is no alerts table, nothing to mark as read, and no chance of a stale row
claiming an over-budget that was fixed an hour ago. Fetch the dashboard again
and the list is current.

---

## 6. The lists

- **`todayItems`** — everything logged on today's date where the user is, newest
  first. Empty for any month that is not the current one. Empty is the normal
  state before the first purchase of the day, not an error.
- **`recent`** — the ten newest items **in the month being shown**, newest
  first.

Both are full expense objects, the same shape [`GET /expenses`](./expenses.md)
returns, so one renderer draws both. For anything beyond ten, or for filtering
and search, go to `/expenses`.

---

## 7. A whole response

```json
{
  "data": {
    "month": "2026-12",
    "today": "2026-12-17",
    "isCurrentMonth": true,
    "daysInMonth": 31,
    "daysRemaining": 15,
    "currencies": [
      {
        "currency": "USD",
        "income": "1200.00",
        "spent": "133.95",
        "remaining": "1066.05",
        "spentToday": "133.95",
        "dailyLimit": "38.70",
        "safePerDay": "71.07",
        "expenseCount": 2,
        "byCategory": [
          {
            "categoryId": "26e5309e-4cb0-4439-9d43-51ff2215b530",
            "name": "Food",
            "color": "#ef4444",
            "amount": "133.95",
            "count": 2,
            "budget": "120.00",
            "overBudget": true
          }
        ]
      },
      {
        "currency": "KHR",
        "income": "2000000",
        "spent": "0",
        "remaining": "2000000",
        "spentToday": "0",
        "dailyLimit": "64516",
        "safePerDay": "133333",
        "expenseCount": 0,
        "byCategory": []
      }
    ],
    "todayItems": ["… expense objects …"],
    "recent": ["… expense objects …"],
    "alerts": [
      {
        "code": "DAILY_OVER",
        "currency": "USD",
        "limit": "38.70",
        "actual": "133.95",
        "categoryId": null,
        "categoryName": null,
        "thresholdPct": null
      },
      {
        "code": "CATEGORY_OVER",
        "currency": "USD",
        "limit": "120.00",
        "actual": "133.95",
        "categoryId": "26e5309e-4cb0-4439-9d43-51ff2215b530",
        "categoryName": "Food",
        "thresholdPct": null
      }
    ]
  }
}
```

Those figures are a real response, not an invented one: `1066.05 = 1200 − 133.95`,
`38.70 = ⌊1200 ÷ 31⌋`, `71.07 = ⌊1066.05 ÷ 15⌋`, `133333 = ⌊2000000 ÷ 15⌋`.

---

## 8. Rules worth knowing before you build the screen

1. **Build the whole screen from this one call.** Mixing in a second request
   reintroduces the disagreement it exists to prevent.
2. **`null` is not zero.** `income: null` means "no income in this currency" —
   show no progress bar, not a bar at 0 %.
3. **Never add the currency blocks together.** There is no combined total and
   there never will be.
4. **Use `today` and `isCurrentMonth`** rather than comparing dates on the
   client; the server already knows the user's timezone.
5. **Alerts have no text.** Write the sentences; see section 5.
6. **A budget in another currency reads as `null`.** The KHR block shows no
   budget for Food even when Food has a $120 one.
7. **An empty `currencies` is a real state**, not a failure.

---

## 9. Try it

- **REST Client:** [`dashboard.http`](./dashboard.http) — builds a month from
  scratch and watches each figure move.
- **Swagger UI:** the staging docs site.

---

## 10. Not in this module

The daily series and the month-on-month comparison are in
[reports.md](./reports.md) (`/reports/monthly`), along with the CSV export.

This endpoint **applies** the alert rules but does not expose the settings
behind them. Reading and changing those is [alerts.md](./alerts.md)
(`/alert-settings`), which also documents each rule in full and offers the same
list on its own at `/alerts/current` for a screen that wants the banner without
the rest of the dashboard.
