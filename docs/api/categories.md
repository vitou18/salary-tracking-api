# Categories

**Audience:** the UI developer building the Categories screen, the budget
editor, and the category picker that the Add spending screen uses.

Base URL: `{{host}}/api/v1`. Every endpoint needs a session cookie, and
anything that changes data needs `X-Requested-With: salary-tracking` — see
[auth.md](./auth.md).

---

## 1. Read this first: Delete does not always delete

> **A category that has never been used is deleted. A category with spending or
> a repeat behind it is archived.**

That is not a quirk; it is the point. A category is the label on every past
report. Deleting "Dining out" after a year of lunches would turn a year of
reports into spending with no name, so the API refuses to let that happen — the
foreign keys are `on delete restrict`, so even a bug cannot lose the history.

An archived category:

- **disappears from the picker** — it is left out of `GET /categories` unless
  you ask for it;
- **still names old spending** — every past report shows its name, colour and
  totals exactly as before;
- **still holds the name** — see section 4, this is the one genuinely surprising
  rule;
- **can be restored** with `PATCH { "archived": false }`.

`DELETE` answers **200 with the outcome in the body**, not 204, because the UI
has to say which happened:

```json
{ "data": { "outcome": "archived", "category": { "archived": true, "…": "…" } } }
{ "data": { "outcome": "deleted",  "category": null } }
```

Every category in a list carries `expenseCount` and `recurringCount`, so the UI
can get the confirmation dialogue right **before** pressing Delete:

| Counts            | What to say                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| both `0`          | "Delete _Hobbies_? This cannot be undone."                                                                               |
| `expenseCount: 6` | "_Dining out_ is used by 6 items. It will be archived and kept out of your list, and your past reports will not change." |

---

## 2. Endpoints

### GET /categories

```json
{
  "data": [
    {
      "id": "26e5309e-4cb0-4439-9d43-51ff2215b530",
      "name": "Food",
      "color": "#ef4444",
      "budget": { "currency": "USD", "amount": "120.00" },
      "sortOrder": 1,
      "archived": false,
      "archivedAt": null,
      "expenseCount": 6,
      "recurringCount": 1,
      "createdAt": "2026-12-01T08:00:00.000Z",
      "updatedAt": "2026-12-17T03:14:15.000Z"
    }
  ],
  "meta": { "page": 1, "pageSize": 1, "total": 1 }
}
```

Ordered by `sortOrder`, then name. Six come with every account: **Food,
Transport, Housing, Utilities, Health, Other**, in that order, with no budgets.

| Query                  | Default | Use it for                                                                              |
| ---------------------- | ------- | --------------------------------------------------------------------------------------- |
| `includeArchived=true` | `false` | Report filters, which must still name spending in categories the user has since removed |

Leave it off for the picker on Add spending — an archived category cannot take
new spending (the API answers 409), so offering it would only produce an error.

### POST /categories

```http
POST /api/v1/categories
Content-Type: application/json
X-Requested-With: salary-tracking

{
  "name": "Groceries",
  "color": "#14b8a6",
  "budget": { "currency": "KHR", "amount": "400000" }
}
```

**201** with the new category. `budget` and `sortOrder` are optional;
`sortOrder` defaults to the end of the list.

### GET /categories/{id}

**200**, or **404** for an id that does not exist _or_ belongs to someone else —
the two are indistinguishable on purpose.

### PATCH /categories/{id}

```http
PATCH /api/v1/categories/26e5309e-4cb0-4439-9d43-51ff2215b530
Content-Type: application/json
X-Requested-With: salary-tracking

{ "budget": { "currency": "USD", "amount": "150" } }
```

A field left out is unchanged. Specifically:

| Field             | Effect                                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `name`            | Renames everywhere at once — reports read the name through the category, so old reports show the new name |
| `color`           | Must be in the palette (section 3)                                                                        |
| `budget`          | An object sets it; **`null` clears it**                                                                   |
| `sortOrder`       | Reorders; send one PATCH per moved category after a drag                                                  |
| `archived: false` | **Restores** an archived category                                                                         |

`archived: true` is a **422**. There is deliberately no way to archive here —
`DELETE` is the one place that decides, so the "is it in use" rule lives in one
place.

An empty body is a 422: give at least one field.

### DELETE /categories/{id}

See section 1. **200** with `outcome`. Deleting an already-archived category
that is in use reports `archived` again and keeps the original `archivedAt`, so
a double-click is harmless.

---

## 3. Colours

`color` must be one of twelve. Not any `#rrggbb`: charts and budget bars have to
stay legible side by side, and a free colour picker can produce two categories
nobody can tell apart or one invisible on the dark theme. The UI picks from a
swatch anyway, so accepting more than it offers would only allow a category the
colour picker cannot then edit.

|                             |                               |                            |                                 |
| --------------------------- | ----------------------------- | -------------------------- | ------------------------------- |
| `#ef4444` red · _Food_      | `#f59e0b` amber · _Transport_ | `#3b82f6` blue · _Housing_ | `#10b981` emerald · _Utilities_ |
| `#8b5cf6` violet · _Health_ | `#64748b` slate · _Other_     | `#ec4899` pink             | `#f97316` orange                |
| `#84cc16` lime              | `#14b8a6` teal                | `#06b6d4` cyan             | `#6366f1` indigo                |

Upper case is accepted and folded down — `#EF4444` works and comes back as
`#ef4444`. Anything else is a 422 that lists the whole palette in the `issue`,
so the UI never has to hard-code it.

---

## 4. Names

Unique per account, **case-insensitively**: "Food" and "food" are one category,
and leading or trailing spaces are trimmed before the check. A duplicate is a
**409**, with `details[0].field` of `name`.

**Archiving does not free the name.** This is the one rule worth building a
message around. A user who archived "Food" and tries to create it again gets a
409 saying so:

> You already have a category called Food. If it is archived, restore it instead
> of creating a second one.

Show that message, or better: when a create fails with 409, look the name up in
`GET /categories?includeArchived=true` and, if it is archived, offer **"Restore
_Food_"** instead of an error. That turns a dead end into one tap.

---

## 5. Budgets

A budget is optional, monthly, and **carries its own currency**.

- A `$120` food budget says nothing about riel spending. Budgets are compared
  and alerted on per currency and never converted.
- `null` or omitted means no budget, and the category then never raises an
  over-budget alert.
- An amount of `"0"` is a **422** — a budget of nothing is `null`, and allowing
  both would give the alert two ways to say the same thing.
- KHR budgets take no decimals: `"400000"`, not `"400000.00"`. A fraction of a
  riel is a 422. See [income.md section 1](./income.md#1-the-one-rule) for why.

Spending against a budget appears in the dashboard and reports (M7, M8) as
`by_category`, which carries the budget alongside the total, so the UI does not
have to join the two itself.

---

## 6. Error codes

| Status | Code               | When                                                      |
| ------ | ------------------ | --------------------------------------------------------- |
| 401    | `SESSION_EXPIRED`  | No session                                                |
| 403    | `CSRF_FAILED`      | `X-Requested-With` missing on POST, PATCH or DELETE       |
| 404    | `NOT_FOUND`        | No such category, or it is someone else's                 |
| 409    | `CONFLICT`         | That name is taken, **including by an archived category** |
| 422    | `VALIDATION_ERROR` | See below                                                 |

| `field`         | `issue`                                                  |
| --------------- | -------------------------------------------------------- |
| `name`          | `is required` / `must be at most 60 characters`          |
| `name`          | `is already used by one of your categories` (on the 409) |
| `color`         | `must be one of: #ef4444, #f59e0b, …`                    |
| `budget.amount` | `must be greater than zero`                              |
| `budget.amount` | `must be a whole number of riel`                         |
| `id`            | `is not a valid category id`                             |
| _(root)_        | `give at least one field to change`                      |

---

## 7. Business rules worth knowing

1. **Six defaults at register**, created in the same transaction as the account,
   so no screen has to handle "this user has no categories yet".
2. **Renaming is always allowed**, even with spending behind it. Reports read
   the name through the category, so the rename applies to history too. If
   someone wants the old reports to keep the old name, they want a _new_
   category, not a rename.
3. **Archived categories refuse new spending** with a 409 (`categoryId: is
archived`), so the picker should leave them out.
4. **Deleting an unused category frees its name**; archiving does not.
5. **`sortOrder` is not compacted.** Deleting category 3 leaves a gap, which is
   harmless — the list is sorted, not indexed. A new category lands at the end.

---

## 8. Try it

- **REST Client:** [`categories.http`](./categories.http) — the archive flow is
  requests 9–14.
- **Swagger UI:** the staging docs site.

---

## 9. Not in this module

Spending itself is M6; the dashboard that shows spending against these budgets
is M7; over-budget alerts are M9.
