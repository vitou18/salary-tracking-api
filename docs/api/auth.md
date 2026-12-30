# Auth and accounts

**Audience:** the UI developer building Register, Log in, Forgot password, Reset
password and Devices. You should be able to build all five screens from this
page without asking a question; if you have to ask one, that is a bug in this
page, so tell us and we will fix it.

Base URL: `{{host}}/api/v1`. Everything on this page sits under it.

---

## 1. How a session works

There is one cookie, and the API sets it. The UI never reads it, never stores a
token, and never sends an `Authorization` header.

|             |                                                                 |
| ----------- | --------------------------------------------------------------- |
| Cookie name | `st_session`                                                    |
| Flags       | `HttpOnly; Secure; SameSite=Strict; Path=/`                     |
| Lifetime    | 30 days, **sliding**: using the API pushes the expiry out again |
| Set by      | `POST /auth/register`, `POST /auth/login`                       |
| Cleared by  | `POST /auth/logout`, `POST /auth/reset-password`, and any 401   |

`HttpOnly` means `document.cookie` cannot see it, which is the point: a script
injected into the page cannot steal the session. There is nothing for the UI to
keep in `localStorage`, and nothing to put in a header.

**What the UI must do:** send `credentials: 'include'` on every request. In
development the UI is on `http://localhost:5173` and the API on
`http://localhost:8787`, which are different origins, so without it the browser
sends no cookie and every call is a 401.

```ts
const response = await fetch(`${API}/auth/sessions`, {
  credentials: 'include',
  headers: { 'X-Requested-With': 'salary-tracking' },
});
```

**Am I signed in?** There is no "check my session" endpoint in M2. Call
`GET /me` (M10) on start-up, or `GET /auth/sessions` until that lands: a 200
means signed in, a 401 means go to Log in.

### The CSRF header

Every `POST`, `PUT`, `PATCH` and `DELETE` must send:

```
X-Requested-With: salary-tracking
```

Without it the answer is **403** with code `CSRF_FAILED`, before the body is
even read. `GET`, `HEAD` and `OPTIONS` do not need it.

Why: the session is a cookie, so another site could otherwise make the browser
send it. A custom header cannot be added to a cross-origin request without a
CORS preflight, and this API only allows preflights from the origins in
`APP_ORIGIN`. Set the header once, in your fetch wrapper, and forget it.

Requests from a browser must also carry an `Origin` the API allows — the browser
sets that itself, so there is nothing to do. A request with no `Origin` at all
(curl, the `.http` file below) is allowed through, because nothing can make
those send the cookie.

---

## 2. Endpoints

### POST /auth/register

Creates the account, its six default categories, its income settings and its
alert settings, in one transaction, and signs it in.

```http
POST /api/v1/auth/register
Content-Type: application/json
X-Requested-With: salary-tracking

{
  "email": "sok@example.com",
  "password": "correct horse battery staple",
  "fullName": "Sok Dara",
  "defaultCurrency": "USD",
  "language": "en",
  "timezone": "Asia/Phnom_Penh"
}
```

`defaultCurrency` (`USD` | `KHR`, default `USD`), `language` (`en` | `km`,
default `en`) and `timezone` (default `Asia/Phnom_Penh`) are optional. Any field
not listed above is rejected, rather than quietly ignored.

**201**, and `Set-Cookie: st_session=…`:

```json
{
  "data": {
    "id": "6c3a1e8e-5f1b-4a6b-9e11-0c2c0a9d5a21",
    "email": "sok@example.com",
    "fullName": "Sok Dara",
    "defaultCurrency": "USD",
    "language": "en",
    "timezone": "Asia/Phnom_Penh",
    "darkMode": false,
    "avatar": null,
    "createdAt": "2026-12-17T03:14:15.000Z"
  }
}
```

The new account is already signed in — do not send the user to Log in
afterwards.

| Status | Code               | When                                                                |
| ------ | ------------------ | ------------------------------------------------------------------- |
| 409    | `CONFLICT`         | That address already has an account. `details[0].field` is `email`. |
| 422    | `VALIDATION_ERROR` | Any field is unacceptable. See the password rules below.            |
| 403    | `CSRF_FAILED`      | The `X-Requested-With` header is missing.                           |
| 429    | `RATE_LIMITED`     | More than 10 attempts a minute.                                     |

### POST /auth/login

```http
POST /api/v1/auth/login
Content-Type: application/json
X-Requested-With: salary-tracking

{ "email": "sok@example.com", "password": "correct horse battery staple" }
```

**200** with the same profile body as register, and the cookie.

A wrong password and an address with no account give **exactly the same 401**,
with the same body, and take about the same time:

```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "That email or password is not right."
  }
}
```

Show that message as it is. Do not write "no account with that email" — the API
deliberately does not tell you which it was, because that is how an attacker
finds out which addresses are worth attacking.

Limited to **10 attempts a minute per IP address and 10 a minute per email
address**. The second limit means the Log in screen should not retry by itself.

### POST /auth/logout

```http
POST /api/v1/auth/logout
X-Requested-With: salary-tracking
```

**204**, cookie cleared. Signs out this device only; other devices stay signed
in. Needs a session, so it answers 401 if there is none — treat that as success
on the Log out button, since the user is signed out either way.

### GET /auth/sessions

Every session of this account that has not expired, newest activity first.

**200**:

```json
{
  "data": [
    {
      "id": "d4f0f0a4-9f34-4e4f-9b5e-2b4a3c1d0e9f",
      "current": true,
      "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "createdAt": "2026-12-01T08:00:00.000Z",
      "lastSeenAt": "2026-12-17T03:14:15.000Z",
      "expiresAt": "2027-01-16T03:14:15.000Z"
    }
  ],
  "meta": { "page": 1, "pageSize": 1, "total": 1 }
}
```

`current: true` marks the device making the request. Label it "This device" and
keep it out of a "sign out everywhere" action, or do it last.

`userAgent` is whatever the browser sent, truncated to 200 characters, and may
be `null`. It is **untrusted text from the client** — render it as text, never
as HTML. `lastSeenAt` is only accurate to the hour: the API refreshes it at most
once an hour so that reading your own data does not write a row on every call.

### DELETE /auth/sessions/{id}

```http
DELETE /api/v1/auth/sessions/d4f0f0a4-9f34-4e4f-9b5e-2b4a3c1d0e9f
X-Requested-With: salary-tracking
```

**204**. Passing the current session's id is allowed and is the same as logging
out — the cookie is cleared too, so check for that before you redirect.

**404** for a session that does not exist _and_ for one belonging to someone
else; the two are indistinguishable on purpose.

### POST /auth/forgot-password

```http
POST /api/v1/auth/forgot-password
Content-Type: application/json
X-Requested-With: salary-tracking

{ "email": "sok@example.com" }
```

**200**, always, whatever the address:

```json
{ "data": { "message": "If that address has an account, a reset link is on its way." } }
```

Show `data.message` as it is. Do not write "Check your inbox" — the API will not
tell you whether there is an account, so the UI must not imply that it knows.

Asking again replaces the previous link rather than leaving several valid at
once. The link is valid for **30 minutes** and works **once**.

The link points at `{APP_BASE_URL}/reset-password?token=…`, so the UI needs a
route at `/reset-password` that reads `token` from the query string.

### POST /auth/reset-password

```http
POST /api/v1/auth/reset-password
Content-Type: application/json
X-Requested-With: salary-tracking

{ "token": "<from the link>", "password": "a brand new long password" }
```

**204**. **Every session of that account is deleted**, including the one that
asked, so send the user to Log in afterwards with the new password. That is
deliberate: if the password was reset because a device was stolen, the thief is
thrown out.

**401** `INVALID_CREDENTIALS` covers unknown, expired and already-used tokens —
one answer for all three. Offer "ask for a new link" rather than explaining
which it was.

---

## 3. Password rules

- At least **12 characters**, at most 256.
- Must not be only spaces.
- Must not contain the local part of the email address (`sok` in
  `sok@example.com`).
- **No composition rules.** No required capital, digit or symbol. They push
  people towards `Password1!`, which is worse; length is what helps. Say
  "at least 12 characters" in the UI and nothing else.

A password that breaks a rule comes back as 422 with the rule as the `issue`,
so the field error can be shown verbatim:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "One or more values are not valid.",
    "details": [{ "field": "password", "issue": "must be at least 12 characters" }]
  }
}
```

`POST /auth/login` applies none of these rules: an existing account may predate
a change to them, and checking the length there would tell an attacker which
guesses were even possible.

---

## 4. Error codes

Every error has the same shape:

```json
{ "error": { "code": "…", "message": "…", "details": [{ "field": "…", "issue": "…" }] } }
```

`details` appears on validation and conflict errors only.

| Status | Code                  | Meaning                                                               | What the UI should do                                  |
| ------ | --------------------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| 400    | `BAD_REQUEST`         | The body is not valid JSON                                            | A bug — report it                                      |
| 401    | `INVALID_CREDENTIALS` | Wrong email or password, or a dead reset token                        | Show `message`; stay on the form                       |
| 401    | `SESSION_EXPIRED`     | No cookie, or it is no longer usable                                  | Go to Log in                                           |
| 403    | `CSRF_FAILED`         | The `X-Requested-With` header is missing or the origin is not allowed | A bug — the header is missing from the fetch wrapper   |
| 404    | `NOT_FOUND`           | No such session                                                       | Refresh the device list                                |
| 409    | `CONFLICT`            | That email already has an account                                     | Field error on `email`, offer Log in                   |
| 422    | `VALIDATION_ERROR`    | A value is unacceptable                                               | Field errors from `details`                            |
| 429    | `RATE_LIMITED`        | Too many attempts                                                     | Show `message`; `Retry-After` says how long in seconds |
| 500    | `INTERNAL_ERROR`      | Our fault                                                             | Generic message; quote `X-Request-Id` in the report    |
| 503    | `SERVICE_UNAVAILABLE` | The database or mail server is unreachable                            | "Try again shortly"                                    |

Every response carries `X-Request-Id`. Put it in your error reports: it matches
a line in our logs exactly.

---

## 5. Business rules worth knowing

1. **Register creates more than a user.** Six categories (Food, Transport,
   Housing, Utilities, Health, Other), an `income_settings` row and an
   `alert_settings` row all appear at the same moment. The Categories and
   Income screens never have to handle "this user has no settings yet".
2. **The address is case-insensitive.** `Sok@Example.com` and
   `sok@example.com` are one account. It is stored and returned lower-cased.
3. **Changing the password signs every device out**, including the one that
   did it.
4. **Sessions slide.** A user of the app is never signed out; one who stops for
   30 days is.
5. **One live reset link per account.** Asking again invalidates the last one.

---

## 6. Try it

- **Swagger UI:** the staging docs site, "Authorize" is not needed — sign in
  with `POST /auth/login` and the browser keeps the cookie for the rest of the
  page.
- **REST Client:** [`auth.http`](./auth.http) in this folder. Open it in VS Code
  with the REST Client extension and click "Send Request" from the top down;
  the cookie carries from one request to the next.
- **openapi.json:** generated from the same schemas the API validates with, so
  it cannot drift from this page. `pnpm docs:openapi`.

---

## 7. Not in M2

`GET /me`, `PATCH /me` and `PATCH /me/password` are M10. Until then there is no
way to change a password while signed in — only the forgot-password flow — and
no way to read the profile other than the body of register and login.
