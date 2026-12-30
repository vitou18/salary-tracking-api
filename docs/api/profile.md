# Profile and app settings

**Audience:** the UI developer building the settings screen, and whoever
restores the session on page load.

Base URL: `{{host}}/api/v1`. Needs a session cookie — see
[auth.md](./auth.md).

---

## 1. Read this first: `GET /me` is how a session is restored

There is no token to keep and nothing to decode. On page load, call `GET /me`:

- **200** — the cookie is still good, and here is the profile.
- **401** — it is not. Send the user to Log in.

```json
{
  "data": {
    "id": "7426f2f6-17fd-488e-95e4-a0f5c2d93347",
    "email": "sok@example.com",
    "fullName": "Sok Dara",
    "defaultCurrency": "USD",
    "language": "en",
    "timezone": "Asia/Phnom_Penh",
    "darkMode": false,
    "avatar": null,
    "createdAt": "2026-12-17T09:54:59.762Z"
  }
}
```

That is the same object register and login return — one answer to "what is a
user", so the three can never disagree about a field. It costs no database
round trip: resolving the session read this row already.

It carries no password, no hash and no token. Nothing in this API ever returns
one.

---

## 2. `PATCH /me`

Send only what changes; anything left out is left alone. At least one field is
required.

```json
{
  "language": "km",
  "darkMode": true,
  "defaultCurrency": "KHR"
}
```

The answer is the whole profile as it now stands, so a settings screen needs no
follow-up read.

| Field             | Effect                                                                              |
| ----------------- | ----------------------------------------------------------------------------------- |
| `fullName`        | Shown in the app, used in the reset email. Trimmed.                                 |
| `defaultCurrency` | `USD` or `KHR`. Preselected for new spending; **changes nothing already recorded**. |
| `language`        | `en` or `km`.                                                                       |
| `timezone`        | An IANA name. **Section 3 — this one is not cosmetic.**                             |
| `darkMode`        | A preference, stored so it follows the user between devices.                        |
| `avatar`          | The bare filename of a profile picture, or `null` to remove it. **See below.**      |

### `language` does not translate anything

The API returns no sentences to translate. It is stored so the **UI** knows
which language to render — including the alert wording the UI writes itself; see
[alerts.md](./alerts.md) section 1. Error messages from the API are English, and
a UI showing them to a Khmer speaker should map on `code`, not display
`message`.

### The profile picture is not uploaded here

Same split as a category icon ([categories.md section 4](categories.md)), for the
same reason: the upload service needs a token that is not this API's, and this
API does not know where that service is.

1. The client uploads the image to that service with **its own token**, and gets
   a filename back.
2. The client sends that filename here as `avatar`.
3. This API stores **the filename and nothing else**.

```http
PATCH /api/v1/me
Content-Type: application/json
X-Requested-With: salary-tracking

{ "avatar": "a3f1c0-avatar.png" }
```

A cache-busting `?v=2` is stripped. **A URL is a 422**, including one on the
upload service itself — only a filename is stored, so there is never a
caller-chosen host or scheme in a value you later drop into an `<img src>`.
There is no avatar URL in the response: **compose it on your own side**, because
your client is the side that knows where the files live.

`avatar: null` removes the picture. Leaving `avatar` out of the body leaves it
alone, so a rename cannot lose it.

Accepted extensions are `png jpg jpeg webp avif gif svg`, the same list category
icons use — one rule, in `src/lib/uploaded-image.ts`, because both are guarded by
a database check constraint built from it. **`svg` is accepted**, so show it
through `<img>` or serve it with a `sandbox` Content-Security-Policy: an SVG is a
document that can carry script.

### The email address cannot be changed

It is not in the schema, so sending it is a 422. The address is the account's
identity and the route a password reset takes, so moving it needs a
confirm-the-new-address flow that v1 does not have (PLAN 10.1 lists the five
fields above and no more). Accepting a new address without that flow would let
one typo lock somebody out of their own account for good.

### Refusals

| Body                                  | Answer                                                |
| ------------------------------------- | ----------------------------------------------------- |
| `{}`                                  | 422 on `(body)` — `give at least one field to change` |
| `{ "timezone": "Mars/Olympus_Mons" }` | 422 on `timezone` — `must be an IANA time zone name`  |
| `{ "fullName": "   " }`               | 422 — a name of only spaces is not a name             |
| any unknown field                     | 422 — the schema is strict                            |

An unknown field answers with **two** details: the unrecognised key, and
"give at least one field to change" — because once the unknown key is dropped
there is nothing left to change. Both are true; show the first.

---

## 3. Changing `timezone` moves the history

This is the one field on the screen that changes what the user sees everywhere
else, and it deserves more than a dropdown next to dark mode.

An expense is stored as an **instant**. Which calendar day and which month it
belongs to is worked out in the timezone on this profile, **every time it is
asked** — see [expenses.md](./expenses.md) section 2. So changing the timezone
edits no stored row and re-buckets the entire history.

A worked example, and a real one — this is a test in the suite:

|                              |                                                 |
| ---------------------------- | ----------------------------------------------- |
| Stored instant               | `2026-09-30T17:30:00.000Z`                      |
| In `Asia/Phnom_Penh` (UTC+7) | 1 October, 00:30 → `localDate: "2026-10-01"`    |
| In `Etc/UTC`                 | 30 September, 17:30 → `localDate: "2026-09-30"` |

So after `PATCH /me { "timezone": "Etc/UTC" }`:

- `GET /expenses?month=2026-10` goes from 1 result to **0**.
- `GET /expenses?month=2026-09` goes from 0 to **1**.
- Last month's totals change, the budget that month is judged against changes,
  and whether an alert fired changes with it.
- `spentAt` is untouched. The fact did not move; only the answer to "which day
  was that" did.

That is correct, not a bug to work around: the instant is the fact, and "which
day was that" only has an answer from somewhere. But it means:

1. **Confirm a timezone change**, with a sentence about what it does.
2. **Do not auto-detect it silently.** Somebody on holiday has not stopped
   living where they live.
3. **Refresh everything afterwards** — the dashboard, the reports, any cached
   month. Every figure the API gave you before the change was answered from the
   old timezone.

---

## 4. `PUT /me/password`

```json
{
  "currentPassword": "correct horse battery staple",
  "newPassword": "a-rather-better-passphrase"
}
```

**204, with no body.** The profile has not changed and the session that made
the request still works, so there is nothing to report.

### The current password is required, even with a valid session

A session proves the browser was signed in at some point. It does not prove the
person at the keyboard is the owner: an unattended laptop, a borrowed phone and
a stolen cookie all pass the session check. Without this, any of them could set
a new password and own the account outright. Asking for the current one is the
difference between losing a session and losing the account.

A wrong current password is **401 `INVALID_CREDENTIALS`** — the same code and
the same message as a failed login, so neither reply tells an attacker anything
the other does not. It is deliberately not a 422: the value is well-formed, the
credential is wrong.

The route is **rate limited per account** even behind a session, because it is
the one endpoint that would let somebody holding a session trade it for a
permanent credential of their own. Too many attempts gets 429.

### Every other session is signed out

Someone changing a password is often doing it because they think somebody else
has the old one. Leaving those sessions alive would mean the new password
changed nothing for the only case that matters — a stolen cookie would keep
working for its full thirty days, and the person who just secured their account
would have been told a comforting lie.

**The session that made the request stays.** Signing the user out of the app
they are holding, as a reward for good security hygiene, is how you teach people
never to change their password. [`GET /auth/sessions`](./auth.md) shows what is
left.

Verified end to end:

| Step                           | Session 1 (asked) | Session 2 (other device) |
| ------------------------------ | ----------------- | ------------------------ |
| Before                         | 200               | 200                      |
| After `PUT /me/password` → 204 | **200**           | **401**                  |

### The new password

Same rules as registration: at least 12 characters, not only spaces, and it must
not contain the local part of the email address. It must also differ from the
current one.

| Body                                            | Answer                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| wrong `currentPassword`                         | 401 `INVALID_CREDENTIALS`                                            |
| `newPassword` equal to `currentPassword`        | 422 on `newPassword` — `must be different from the current password` |
| `newPassword` shorter than 12                   | 422 on `newPassword` — `must be at least 12 characters`              |
| `newPassword` containing the email's local part | 422 on `newPassword` — `must not contain your email address`         |

The **current** password is deliberately not checked against those rules. An
account may predate a change to them, and the reply to a wrong guess has to read
the same whether or not the guess was even a legal password.

---

## 5. Rules worth knowing before you build the screen

1. **Call `GET /me` on page load** to restore the session; 401 means Log in.
2. **`PATCH /me` returns the whole profile** — no follow-up read needed.
3. **Confirm a timezone change and refresh everything after it.** Section 3.
4. **`defaultCurrency` changes nothing already recorded.** It is a default for
   the next item, not a conversion — nothing in this API ever converts.
5. **`language` is for you, not for the API.** Map errors on `code`.
6. **A password change signs out the other devices**, and says so with 204.
   Tell the user that is what happened.
7. **The email address is fixed in v1.** Do not render a field for it.

---

## 6. Try it

- **REST Client:** [`profile.http`](./profile.http) — changes each field, reads
  it back, moves the timezone and watches an expense change month.
- **Swagger UI:** the staging docs site.

---

## 7. Not in this module

Signing in, signing out, the session list and the forgotten-password flow are
in [auth.md](./auth.md).

Deleting an account is **not built**, and not because it was ruled out: PLAN’s
scope table (section 2) does not mention it in either column, so it is
unspecified rather than excluded. Worth raising before v1 if the UI needs a
"close my account" button — the data would cascade from `users` cleanly, but
there is no endpoint and no decision about confirmation or a grace period.
