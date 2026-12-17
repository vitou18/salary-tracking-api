-- ============================================================================
-- One-time bootstrap. Run ONCE per Supabase project (dev and prod), as the
-- project owner, BEFORE the first `pnpm db:migrate`. Migration 0001 grants
-- policies to `salary_app`, so the role has to exist by then, and the schema
-- uses `citext`, so that extension does too.
--
-- Run it with either:
--   psql "<owner connection string>" -f drizzle/bootstrap/01-salary-app-role.sql
--   or paste it into the Supabase SQL editor
--
-- Replace the password on line 40 first.
--
-- PLAN 0.2 / 1.2: the API connects as `salary_app`, which has table rights but
-- is NOT the owner and does NOT have BYPASSRLS, so row-level security applies
-- to it. Migrations keep running as the owner.
--
-- This matters more than it looks on Supabase: the `postgres` role there has
-- rolbypassrls = true. Point the Worker at that role and every policy in
-- migration 0001 is silently skipped, and the two-user isolation test would
-- pass against a database with no protection at all.
-- ============================================================================

-- 1. Extensions the schema needs.
--    citext   case-insensitive email, so one address is one account
--    pgcrypto gen_random_uuid() on servers older than PostgreSQL 13
--    pg_trgm  the GIN index behind expense name search (`/expenses?q=coffee`)
create extension if not exists citext;
create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- 2. The role the API logs in as.
--
-- The restrictive attributes are spelled out rather than left to the defaults,
-- so reading this file tells you what the role can do. They are also what the
-- Supabase owner is allowed to set: it is not a superuser, so it could not
-- grant SUPERUSER or BYPASSRLS even by mistake.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'salary_app') then
    -- CHANGE THIS PASSWORD, then store the connection string only in the
    -- Hyperdrive config -- never in the repo.
    create role salary_app with
      login
      nosuperuser
      nocreatedb
      nocreaterole
      nobypassrls
      password 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
  end if;
end
$$;

-- 3. It may use the schema, but may not create anything in it.
grant usage on schema public to salary_app;
revoke create on schema public from salary_app;

-- 4. Table rights on everything that exists now, and on everything migrations
--    add later. The owner of future tables is whoever runs the migrations, so
--    set the default privileges for that role.
grant select, insert, update, delete on all tables in schema public to salary_app;
grant usage, select on all sequences in schema public to salary_app;

alter default privileges in schema public
  grant select, insert, update, delete on tables to salary_app;
alter default privileges in schema public
  grant usage, select on sequences to salary_app;

-- 5. Check it came out as intended. All three must be false, and login true.
select
  rolcanlogin  as can_login,
  rolsuper     as is_superuser,
  rolbypassrls as bypasses_rls,
  rolcreaterole as can_create_roles
from pg_roles
where rolname = 'salary_app';

-- Note on `app.user_id`: no setup is needed. It is a custom GUC, and Postgres
-- lets any role `set_config` a namespaced setting for the duration of a
-- transaction. The policies read it with `current_setting('app.user_id', true)`,
-- which returns null rather than raising when it was never set, so they fail
-- closed on their own. An earlier version of this file set a database-level
-- default for it; that needs database ownership, which the Supabase owner role
-- does not have, and it was never necessary.
