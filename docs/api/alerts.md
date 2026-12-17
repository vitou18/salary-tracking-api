# Alerts

**Audience:** the UI developer building the alert banners and the "alerts"
screen in settings.

Base URL: `{{host}}/api/v1`. Needs a session cookie — see
[auth.md](./auth.md).

---

## 1. Read this first: the API owns the rule, you own the words

An alert has **no message field**. It gives the code, the currency, the figures
and the category — and you write the sentence.

```json
{
  "code": "CATEGORY_OVER",
  "currency": "USD",
  "limit": "120.00",
  "actual": "133.95",
  "categoryId": "efcce36d-4c62-4798-934b-8e433b59c96b",
  "categoryName": "Food",
  "thresholdPct": null
}
```

That is not laziness. A profile carries `language: en | km`, so any English the
API invented would have to be thrown away for half the users — and a Khmer
translation of an English string the server picked is worse than a Khmer string
you picked. You have the figures, the user's language and the room on screen;
the server has none of those.

**Nothing is stored.** An alert is a fact about the figures as they are at the
moment you ask, worked out on the way out. There is no alerts table, nothing to
mark as read, and no way for a stale row to claim an over-budget that was fixed
an hour ago. Two things follow:

- Fixing the overspend makes the alert disappear by itself.
- The same alert comes back on every call until then. If you want "dismiss for
  today", that is yours to keep on the client.

---

## 2. The three rules

| `code`              | Fires when                                                  | Switched by           |
| ------------------- | ----------------------------------------------------------- | --------------------- |
| `DAILY_OVER`        | `spentToday > dailyLimit`                                   | `notifyDailyOver`     |
| `CATEGORY_OVER`     | A category's `amount > budget`, budget in the same currency | `notifyCategoryOver`  |
| `MONTHLY_THRESHOLD` | `spent >= monthlyThresholdPct %` of the month's income      | the percentage itself |

Every rule is **per currency**, and nothing is ever added across currencies to
reach a limit.

### Two are strictly over; one fires at "reached"

`DAILY_OVER` and `CATEGORY_OVER` need the figure to be **passed**. Spending
exactly $120 of a $120 budget has not passed it. An alert that fires when you
are level is one people learn to ignore — and then they miss the one that
mattered.

`MONTHLY_THRESHOLD` is the deliberate exception: `>=`, not `>`. Its whole job is
to warn _before_ the money is gone, so at 80 % of $1,200 it fires on the $960th
dollar, not the $961st.

### Which fields are set

| Field          | `DAILY_OVER` | `CATEGORY_OVER` | `MONTHLY_THRESHOLD` |
| -------------- | ------------ | --------------- | ------------------- |
| `limit`        | the limit    | the budget      | the share of income |
| `actual`       | spent today  | the category    | the month           |
| `categoryId`   | `null`       | the category    | `null`              |
| `categoryName` | `null`       | the name        | `null`              |
| `thresholdPct` | `null`       | `null`          | 50, 80, 90 or 100   |

---

## 3. `GET /alert-settings`

```json
{
  "data": {
    "dailyLimitMode": "auto",
    "dailyLimitCustom": [],
    "notifyDailyOver": true,
    "notifyCategoryOver": true,
    "monthlyThresholdPct": 80,
    "updatedAt": "2026-12-17T09:21:05.874Z"
  }
}
```

The row is created with the account, in the same transaction, so this never
404s for a signed-in user. Those are the defaults.

`dailyLimitCustom` lists only the currencies that have a figure. A currency
absent from it has **no** custom limit — which in `custom` mode means no limit
at all for that currency, not a limit of zero.

---

## 4. `PUT /alert-settings`

A `PUT`, so the body is the whole setting — the same reasoning as
[`/income-settings`](./income.md). A currency left out of `dailyLimitCustom` is
cleared, which is how "stop capping my riel spending" is said without needing a
null.

```json
{
  "dailyLimitMode": "custom",
  "dailyLimitCustom": [{ "currency": "USD", "amount": "40.00" }],
  "notifyDailyOver": true,
  "notifyCategoryOver": true,
  "monthlyThresholdPct": 80
}
```

### A custom limit **replaces** the automatic one

It does not cap it, and it does not add to it.

| Mode     | `dailyLimit` for a $1,200 December                       |
| -------- | -------------------------------------------------------- |
| `auto`   | `⌊1200 ÷ 31⌋` = **38.70**, and it moves when income does |
| `custom` | exactly what you set — **40.00**, income ignored         |

A custom figure _higher_ than the automatic one is the case that makes this
plain: set $40 on a month whose automatic figure is $38.70 and the limit is
$40.

In `custom` mode a currency you set nothing for has `dailyLimit: null` on the
dashboard, and can never raise `DAILY_OVER`.

### `monthlyThresholdPct` is one of four values

**50, 80, 90 or 100** (PLAN section 6). Anything else is a 422.

A free integer would let someone ask to be warned at 3 %, which fires on the
first coffee of the month and teaches them to ignore the banner. 100 is how to
be told only once the month's income is spent; there is no way to switch this
rule off entirely.

### Refusals

| Body                                          | Answer                                               |
| --------------------------------------------- | ---------------------------------------------------- |
| `custom` with `dailyLimitCustom: []`          | 422 — it would silently mean "no limit at all"       |
| `monthlyThresholdPct: 75`                     | 422 — `must be one of 50, 80, 90, 100`               |
| `{ "currency": "USD", "amount": "0.00" }`     | 422 — a limit of nothing puts every purchase over it |
| `{ "currency": "KHR", "amount": "60000.50" }` | 422 — `must be a whole number of riel`               |
| the same currency twice                       | 422 — `appears twice; give at most one USD amount`   |
| an unknown field                              | 422 — the schema is strict                           |

The field path points at the offending entry, so the UI can mark it:
`dailyLimitCustom.0.amount`, `dailyLimitCustom.1.currency`.

### Switching a rule off hides the alert, not the figures

`notifyCategoryOver: false` removes `CATEGORY_OVER` from `/alerts/current`
**and** from the dashboard's `alerts` — both ask the same evaluator. It does
_not_ change `overBudget`, `budget` or `amount` on the category: those are still
reported, and you can still colour the bar red. Only the alert goes away.

---

## 5. `GET /alerts/current`

```
GET /alerts/current?month=2026-12
```

`month` is optional and defaults to the month **the user** is in, from the
`timezone` on their profile.

```json
{
  "data": {
    "month": "2026-12",
    "today": "2026-12-17",
    "isCurrentMonth": true,
    "alerts": [
      {
        "code": "DAILY_OVER",
        "currency": "USD",
        "limit": "6.45",
        "actual": "50.00",
        "categoryId": null,
        "categoryName": null,
        "thresholdPct": null
      },
      {
        "code": "CATEGORY_OVER",
        "currency": "USD",
        "limit": "120.00",
        "actual": "133.95",
        "categoryId": "efcce36d-4c62-4798-934b-8e433b59c96b",
        "categoryName": "Food",
        "thresholdPct": null
      },
      {
        "code": "MONTHLY_THRESHOLD",
        "currency": "USD",
        "limit": "160.00",
        "actual": "183.95",
        "categoryId": null,
        "categoryName": null,
        "thresholdPct": 80
      }
    ]
  }
}
```

That is a real month: $200 of income (a `monthly-incomes` override), $183.95
spent, $133.95 of it on food against a $120 budget, and $50 of it today against
an automatic limit of `⌊200 ÷ 31⌋ = 6.45`.

`alerts` is grouped by currency, and within a currency it follows the order of
the rule table above. Key on `code` anyway — a list is not an ordered contract.

### Use this, or the dashboard, not both

It returns the same list as the dashboard's `alerts` field, from the same
evaluator over the same figures — **literally the same functions**, not a second
implementation that agrees today. Which to call:

- Building the home screen? Use [`/dashboard`](./dashboard.md); the alerts come
  with it and cost nothing extra.
- Want a banner, a badge or a poll with no figures behind it? Use this. It is
  two queries rather than four, because it skips the expense lists.

Both read inside a REPEATABLE READ snapshot, so an expense logged mid-request
cannot put the totals and the budgets on either side of it and produce an alert
that matches neither.

### `DAILY_OVER` and a month that is not now

`DAILY_OVER` can only fire for the current month. `spentToday` is `"0.00"` in
any other month, because there is no "today" inside a month that is over, so
the rule has nothing to compare.

`isCurrentMonth` is in the response for exactly this: it is the difference
between "they are not over today" and "that question does not apply to this
month". Do not show a cleared daily banner for October.

---

## 6. Rules worth knowing before you build the screen

1. **Write the sentences yourself.** The API gives figures; the user's language
   is on their profile.
2. **Nothing is stored.** No read state, no dismissal, no history. Fix the
   overspend and the alert is gone.
3. **An empty `alerts` is the normal state**, not a failure.
4. **A custom limit replaces the automatic one.** It is not a cap on it.
5. **Switching a rule off does not change the figures** — `overBudget` is still
   true, the bar can still be red.
6. **Never add currencies to reach a limit.** Every rule is judged inside one
   currency.
7. **Check `isCurrentMonth` before trusting the absence of `DAILY_OVER`.**
8. **The settings row always exists.** No need to handle a 404 or create it.

---

## 7. Try it

- **REST Client:** [`alerts.http`](./alerts.http) — builds a month, then
  switches each rule on and off and watches the list change.
- **Swagger UI:** the staging docs site.

---

## 8. Not in this module

Email, SMS, Telegram and push delivery of alerts are **not** built: PLAN
section 2 puts every one of them out of scope for v1. An alert is read when the
client asks for it, and nowhere else.
`dailyLimit`, `spentToday`, `overBudget` and the rest of the figures the rules
judge live on [`/dashboard`](./dashboard.md); the month's history is in
[`/reports`](./reports.md).
