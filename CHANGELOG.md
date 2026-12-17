# Changelog

API changes the UI team needs to know about. PLAN section 8: a breaking change
gets a new API version, never a silent edit.

Dates are the day the change reached `main`. "Unreleased" means it is on `main`
but not yet deployed to production.

## Unreleased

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
