-- Phase 1.2 of PLAN.md: row-level security on every table, keyed on the
-- `app.user_id` that `withUser()` sets for the duration of each request.
--
-- Hand-written rather than generated: Drizzle Kit does not produce policies,
-- grants or functions, and PLAN section 5 expects migrations to cover
-- "tables, RLS, functions".
--
-- The point of this file is that a bug in a service cannot leak another
-- account's data. A query with a forgotten `where user_id = ...` returns that
-- user's rows and no one else's, because Postgres filters before the service
-- ever sees a row.

-- ---------------------------------------------------------------------------
-- 1. Who is this request for?
-- ---------------------------------------------------------------------------

-- `withUser()` runs `set_config('app.user_id', <uuid>, true)` as the first
-- statement of its transaction. Transaction-local, so the value is gone before
-- Hyperdrive hands the connection to the next request.
--
-- `current_setting(..., true)` returns null instead of raising when the setting
-- was never set; `nullif(..., '')` turns the empty default into null too. Every
-- policy below therefore compares against null when no user has been
-- established, and `user_id = null` is null, which is not true, so no row
-- matches. Forgetting `withUser()` fails closed.
create or replace function public.app_current_user_id()
returns uuid
language sql
stable
-- Not SECURITY DEFINER: it reads a setting, nothing more.
set search_path = pg_catalog, pg_temp
as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

comment on function public.app_current_user_id() is
  'The user id for the current request, from the transaction-local app.user_id GUC. Null when unset, so RLS policies fail closed.';

revoke all on function public.app_current_user_id() from public;
grant execute on function public.app_current_user_id() to salary_app;

-- ---------------------------------------------------------------------------
-- 2. Turn RLS on
-- ---------------------------------------------------------------------------

-- `salary_app` is not the owner and has NOBYPASSRLS, so these policies bind it.
-- The owner still bypasses them, which is what lets migrations and the seed
-- script work.
alter table public.users              enable row level security;
alter table public.sessions           enable row level security;
alter table public.password_resets    enable row level security;
alter table public.categories         enable row level security;
alter table public.income_settings    enable row level security;
alter table public.monthly_incomes    enable row level security;
alter table public.expenses           enable row level security;
alter table public.recurring_expenses enable row level security;
alter table public.alert_settings     enable row level security;

-- ---------------------------------------------------------------------------
-- 3. One policy per table: your own rows, for every operation
-- ---------------------------------------------------------------------------

-- `using` filters what can be read, updated or deleted.
-- `with check` filters what can be written, so a row cannot be inserted or
-- moved onto another user.

create policy users_own on public.users
  for all to salary_app
  using (id = public.app_current_user_id())
  with check (id = public.app_current_user_id());

create policy sessions_own on public.sessions
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy password_resets_own on public.password_resets
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy categories_own on public.categories
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy income_settings_own on public.income_settings
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy monthly_incomes_own on public.monthly_incomes
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy expenses_own on public.expenses
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy recurring_expenses_own on public.recurring_expenses
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

create policy alert_settings_own on public.alert_settings
  for all to salary_app
  using (user_id = public.app_current_user_id())
  with check (user_id = public.app_current_user_id());

-- ---------------------------------------------------------------------------
-- 4. The three things that happen before a user is known
-- ---------------------------------------------------------------------------

-- Signing in, resuming a session and redeeming a reset link all have to find a
-- row *before* there is an `app.user_id` to filter by. The policies above
-- correctly refuse that.
--
-- Rather than loosen them, each lookup gets a SECURITY DEFINER function that
-- runs as the owner and returns exactly one user's row, and only when the
-- caller already knows a secret for it. A SQL-injection bug elsewhere in the
-- API still cannot `select * from users`: there is no policy that would allow
-- it and these functions answer one question each.
--
-- Registering needs nothing here. The API generates the new user's id itself,
-- sets `app.user_id` to it, and then every insert -- user, categories, income
-- and alert settings -- satisfies `with check` normally.

-- Sign in. Returns the stored hash so the API can verify it; the comparison is
-- done in the Worker, in constant time, not in SQL.
create or replace function public.auth_find_user_by_email(p_email citext)
returns table (id uuid, password_hash text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select u.id, u.password_hash
  from public.users u
  where u.email = p_email
$$;

comment on function public.auth_find_user_by_email(citext) is
  'Sign-in lookup. SECURITY DEFINER because RLS cannot apply before the user is known. Returns the id and password hash for one exact address.';

revoke all on function public.auth_find_user_by_email(citext) from public;
grant execute on function public.auth_find_user_by_email(citext) to salary_app;

-- Resume a session. The caller must already hold the 256-bit cookie value;
-- only its SHA-256 is stored, so the database never sees the cookie itself.
-- Expired sessions are filtered here, so an expired cookie cannot be used even
-- if the middleware forgets to check.
create or replace function public.auth_find_session(p_token_hash char(64))
returns table (
  session_id uuid,
  user_id uuid,
  expires_at timestamptz,
  last_seen_at timestamptz
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.id, s.user_id, s.expires_at, s.last_seen_at
  from public.sessions s
  where s.token_hash = p_token_hash
    and s.expires_at > now()
$$;

comment on function public.auth_find_session(char) is
  'Session lookup by SHA-256 of the cookie value. SECURITY DEFINER because RLS cannot apply before the session identifies the user. Expired sessions are never returned.';

revoke all on function public.auth_find_session(char) from public;
grant execute on function public.auth_find_session(char) to salary_app;

-- Redeem a password-reset link. One-time and time-limited, both enforced here
-- rather than being left to the service.
create or replace function public.auth_find_password_reset(p_token_hash char(64))
returns table (reset_id uuid, user_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.user_id
  from public.password_resets r
  where r.token_hash = p_token_hash
    and r.used_at is null
    and r.expires_at > now()
$$;

comment on function public.auth_find_password_reset(char) is
  'Reset-link lookup by SHA-256 of the emailed token. SECURITY DEFINER because RLS cannot apply before the token identifies the user. Used or expired tokens are never returned.';

revoke all on function public.auth_find_password_reset(char) from public;
grant execute on function public.auth_find_password_reset(char) to salary_app;

-- ---------------------------------------------------------------------------
-- 5. Grants
-- ---------------------------------------------------------------------------

-- The bootstrap script set default privileges for tables migrations add later,
-- but it ran as the owner before these tables existed. Granting again is
-- harmless and makes this migration stand on its own, so a database restored
-- from migrations alone is complete.
grant select, insert, update, delete on all tables in schema public to salary_app;
grant usage, select on all sequences in schema public to salary_app;

-- Nothing in this schema should be reachable by an unauthenticated or
-- unexpected role.
revoke all on schema public from public;
grant usage on schema public to salary_app;
