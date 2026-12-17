-- ============================================================================
-- One-time bootstrap. Run ONCE per Supabase project (dev and prod), as the
-- project owner, in the Supabase SQL editor, BEFORE the first `pnpm db:migrate`.
--
-- This is not a Drizzle migration: creating roles is an owner-only action and
-- the password must not be committed. Replace :app_password first.
--
-- PLAN 0.2 / 1.2: the API connects as `salary_app`, which has table rights but
-- is NOT the owner and does NOT have BYPASSRLS, so row-level security applies
-- to it. Migrations keep running as the owner.
-- ============================================================================

-- 1. The role the API logs in as.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'salary_app') then
    -- CHANGE THIS PASSWORD, then store the connection string only in the
    -- Hyperdrive config -- never in the repo.
    create role salary_app with login password 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
  end if;
end
$$;

-- Belt and braces: make sure it can never skip RLS.
alter role salary_app with nosuperuser nocreatedb nocreaterole noinherit nobypassrls;

-- 2. It may use the schema, but may not create anything in it.
grant usage on schema public to salary_app;
revoke create on schema public from salary_app;

-- 3. Table rights on everything that exists now, and on everything migrations
--    add later. The owner of future tables is whoever runs the migrations, so
--    set the default privileges for that role.
grant select, insert, update, delete on all tables in schema public to salary_app;
grant usage, select on all sequences in schema public to salary_app;

alter default privileges in schema public
  grant select, insert, update, delete on tables to salary_app;
alter default privileges in schema public
  grant usage, select on sequences to salary_app;

-- 4. Extensions the schema needs.
--    citext   case-insensitive email, so one address is one account
--    pgcrypto gen_random_uuid() on servers older than PostgreSQL 13
--    pg_trgm  the GIN index behind expense name search (`/expenses?q=coffee`)
create extension if not exists citext;
create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- 5. Let the API read and write the per-request user id used by RLS.
--    `app.user_id` is a custom GUC; Postgres allows any role to SET LOCAL a
--    namespaced setting, so no extra grant is required. Declaring it here
--    documents the contract and gives `current_setting('app.user_id', true)`
--    a defined empty value instead of an error.
alter database postgres set "app.user_id" to '';
