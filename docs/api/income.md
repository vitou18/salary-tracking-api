# Income

**Audience:** the UI developer building the Income screen — default salary,
payday, and the per-month overrides. You should be able to build it from this
page without asking a question.

Base URL: `{{host}}/api/v1`. Every endpoint here needs a session cookie and,
for anything that changes data, the `X-Requested-With: salary-tracking` header
— see [auth.md](./auth.md).

---

## 1. The one rule

> **A month's income, per currency, is the override for that month if there is
> one, and the default otherwise.**

That is the whole module. Everything below is a way of reading or writing one
side of it, and `GET /income/{month}` applies it for you.

Two things follow that are easy to get wrong:

**Income is a list, not a figure.** Someone paid in dollars has one entry.
Someone paid in both has two. Someone paid only in riel has one, and USD is
simply absent from every report — not shown as `$0.00`.

| What the API says                              | What it means             | What the UI should show             |
| ---------------------------------------------- | ------------------------- | ----------------------------------- |
| `[]`                                           | No income recorded at all | "Set your income"                   |
| `[{ "currency": "USD", "amount": "0.00" }]`    | Earned nothing in dollars | `$0.00`                             |
| `[{ "currency": "KHR", "amount": "2000000" }]` | Paid in riel only         | The riel figure alone, no USD block |

An absent currency and a zero are different answers. Do not collapse them.

**USD and KHR are never added or converted.** There is no exchange rate
anywhere in this app, by design. Totals, budgets, limits and alerts are worked
out per currency and displayed side by side.

### Amounts are strings, and each currency writes them differently

| Currency | Decimals | Example     | Why                                |
| -------- | -------- | ----------- | ---------------------------------- |
| `USD`    | 2        | `"1200.00"` | Cents exist                        |
| `KHR`    | 0        | `"2000000"` | Riel has no subunit in circulation |

Sending `{"currency": "KHR", "amount": "1000.50"}` is a **422**, not a rounding.
The API will not quietly change a figure someone typed.

Never parse these into a JavaScript `number` for arithmetic. `0.1 + 0.2` is
`0.30000000000000004`, and a month is thousands of additions. Keep them as
strings and let the API do the sums.

---

## 2. Endpoints

### GET /income-settings

```json
{
  "data": {
    "mode": "fixed",
    "payday": 25,
    "defaults": [
      { "currency": "USD", "amount": "1200.00" },
      { "currency": "KHR", "amount": "2000000" }
    ],
    "updatedAt": "2026-12-17T03:14:15.000Z"
  }
}
```

The row is created at register, so this never 404s for a working account. A
brand-new account has `mode: "fixed"`, `payday: 1` and `defaults: []`.

**`mode` is a hint about which screen to show, not a change to the rule.**
`fixed` means "I earn the same every month, show me one figure"; `monthly` means
"show me the per-month screen". The rule in section 1 holds in both. Switching
to `fixed` does not delete the overrides already recorded, and switching to
`monthly` does not discard the defaults — neither switch loses anything, so the
UI can offer the toggle freely.

### PUT /income-settings

```http
PUT /api/v1/income-settings
Content-Type: application/json
X-Requested-With: salary-tracking

{
  "mode": "fixed",
  "payday": 25,
  "defaults": [
    { "currency": "USD", "amount": "1200" },
    { "currency": "KHR", "amount": "2000000" }
  ]
}
```

**200** with the settings as they now stand.

This is a `PUT`: the body replaces the whole setting. **A currency left out of
`defaults` is cleared.** That is how "I no longer earn in riel" is said, and it
is why there is no `PATCH` — with three fields, a partial update would make
"clear this" impossible to express without a null.

So the UI must always send both currencies the user still earns in, even when
only one changed. Read, modify, send the whole thing back.

- `payday` is **1–28**. Not 1–31: a payday of 31 does not exist in February, and
  "the 31st, or the last day if there isn't one" is a rule nobody asked for.
- `amount` may be `"0"` — earning nothing in a currency is a real statement.
- The same currency twice is a 422.

### GET /monthly-incomes?year=2026

```json
{
  "data": [
    {
      "month": "2026-06",
      "amounts": [
        { "currency": "USD", "amount": "1100.00", "note": "Half a month of overtime" },
        { "currency": "KHR", "amount": "2500000", "note": "Festival bonus" }
      ]
    }
  ],
  "meta": { "page": 1, "pageSize": 1, "total": 1 }
}
```

**Only months that have an override appear.** A month that is absent takes the
default, so an empty list means "every month this year uses the default" — not
"no income".

With no `year`, the year **the user** is in, worked out from the `timezone` on
their profile rather than from the server clock. On 1 January the two can
disagree, and the user's answer is the right one.

The `note` belongs to the amount, not to the month, because the stored row is
one per (month, currency). Two currencies in the same month can carry different
notes.

### GET /monthly-incomes/{month}

`{month}` is `YYYY-MM`, e.g. `2026-12`.

**404 when the month has no override.** That is the normal case, not an error,
and it means the month takes the default. If you want the figure rather than the
override, call `GET /income/{month}` instead — it never 404s.

### PUT /monthly-incomes/{month}

```http
PUT /api/v1/monthly-incomes/2026-12
Content-Type: application/json
X-Requested-With: salary-tracking

{
  "amounts": [
    { "currency": "USD", "amount": "1500.00", "note": "Year-end bonus" }
  ]
}
```

**200** — not 201. The month is the resource and it always existed.

Like the settings, this replaces: **a currency left out loses its override** and
falls back to the default. In the example above, if the user also had a KHR
override for December, it is gone and December's riel income comes from the
default again.

At least one amount is required. An empty list is a **422**, not a silent
delete, so there is exactly one way to say "use the default" and it is `DELETE`.

### DELETE /monthly-incomes/{month}

**204.** Removes every override for that month, so it falls back to the
defaults.

**404 when there was nothing to remove.** The UI is deleting something it has
just listed, so nothing there means the list is stale and a refresh is due.

### GET /income/{month}

The rule from section 1, applied:

```json
{
  "data": {
    "month": "2026-12",
    "amounts": [
      { "currency": "USD", "amount": "1500.00", "source": "override" },
      { "currency": "KHR", "amount": "2000000", "source": "default" }
    ]
  }
}
```

`source` is `override` or `default`, so a screen can show
**"$1,500.00 · set for December"** without fetching both resources and combining
them itself.

Note that one currency can be overridden while the other is not, as above.
Overriding USD does not drag KHR with it.

The dashboard (M7) and the reports (M8) call the same service function behind
this endpoint, so this screen and those can never disagree about what a month's
income was.

**Use this endpoint** whenever you need the figure. Do not reimplement
"override, else default" in the UI — that is the one piece of logic that must
not exist in two places.

---

## 3. Error codes

The shapes are the same as everywhere else; see
[auth.md section 4](./auth.md#4-error-codes). The ones specific to this module:

| Status | Code               | When                                                   |
| ------ | ------------------ | ------------------------------------------------------ |
| 401    | `SESSION_EXPIRED`  | No session. Every endpoint here needs one.             |
| 403    | `CSRF_FAILED`      | `X-Requested-With` missing on PUT or DELETE            |
| 404    | `NOT_FOUND`        | That month has no override — often expected, see above |
| 422    | `VALIDATION_ERROR` | See below                                              |

Validation issues the UI should expect, each already a sentence that can be
shown as-is:

| `field`               | `issue`                                                                     |
| --------------------- | --------------------------------------------------------------------------- |
| `defaults.0.amount`   | `must be a whole number of riel`                                            |
| `defaults.0.amount`   | `must be an amount like "12.50", with no symbols or separators`             |
| `defaults.0.amount`   | `must be greater than zero`                                                 |
| `defaults.0.amount`   | `is larger than this app can store`                                         |
| `defaults.1.currency` | `appears twice; give at most one USD amount`                                |
| `payday`              | `must be between 1 and 28`                                                  |
| `month`               | `must be a month like 2026-12, between 2000 and 2100`                       |
| `amounts`             | `give at least one amount, or DELETE the month to fall back to the default` |

Note the indexed paths: `defaults.0.amount` points at the first entry in the
array you sent, so the error can be attached to the right row in the form.

---

## 4. Business rules worth knowing

1. **The settings row exists from register.** Six categories, income settings
   and alert settings are created with the account, so no screen has to handle
   "this user has no settings yet".
2. **`payday` is stored but nothing acts on it yet.** It is for the UI to say
   "your next pay is in 8 days". Recurring expenses (M6) use their own
   `day_of_month`, not this.
3. **Zero beats the default.** An override of `"0"` means the user earned
   nothing that month and reports must show that, not the usual salary.
4. **Clearing a currency does not delete its month overrides.** Removing USD
   from `defaults` leaves any USD override in place, so a month that was
   overridden still reports USD. Delete the months too if the user means "I
   never earn in dollars".
5. **`updatedAt` is on the settings only.** Month overrides do not carry one;
   if you need an audit trail, say so and we will add it.

---

## 5. Try it

- **REST Client:** [`income.http`](./income.http) — sign in with the first
  request, then work down.
- **Swagger UI:** the staging docs site. Sign in with `POST /auth/login` and the
  browser keeps the cookie for the rest of the page.
- **openapi.json:** generated from the same Zod schemas the API validates with.

---

## 6. Not in this module

Categories and their budgets are M5; spending is M6; the dashboard that combines
income with spending is M7. `payday` is not yet used by anything server-side.
