-- ===========================================================================
-- The monthly repeat job (PLAN 6.1): "Cron Trigger job that creates repeats
-- each month (daily run, safe to run twice)".
--
-- Why this is a function and not application code
-- ----------------------------------------------
-- The job has to work across every account, and the Worker connects as
-- `salary_app`, which row-level security binds -- with no `app.user_id` set it
-- sees no rows at all, which is exactly what makes a forgotten `where user_id`
-- harmless everywhere else. So the job cannot "list the users and loop": there
-- is no user to be.
--
-- SECURITY DEFINER is the same answer migration 0001 gave for `auth_find_*`:
-- a narrow function that runs as the owner because the work genuinely precedes
-- knowing who the user is. The surface is deliberately tiny -- it takes no
-- arguments and returns a count -- so a caller cannot use it to read or write
-- anything of their choosing. All it can do is create expenses that an
-- account's own repeats already describe.
--
-- Why "safe to run twice" is a database guarantee here
-- ---------------------------------------------------
-- The Cron Trigger fires daily, Cloudflare may retry it, and `wrangler dev`
-- lets anyone fire it by hand. So the guard cannot be "did we already run
-- today" in JavaScript. Each repeat is *claimed* by an UPDATE whose WHERE
-- clause still says `last_run_month < this month`; a second run updates zero
-- rows and inserts nothing. Two runs at the same instant serialise on the row
-- lock, and the loser's WHERE no longer matches.
-- ===========================================================================

create or replace function public.create_due_recurring_expenses()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  due record;
  claimed integer;
  created integer := 0;
begin
  for due in
    select r.id,
           r.user_id,
           r.category_id,
           r.name,
           r.currency,
           r.amount,
           r.day_of_month,
           r.payment_method,
           u.timezone,
           -- "Today" and "this month" are the user's, not the server's
           -- (PLAN section 6). A repeat on the 1st is due in Phnom Penh seven
           -- hours before it is due in UTC, and the job runs once a day for
           -- everyone, so each row answers for itself.
           public.user_local_date(now(), u.timezone) as local_today,
           date_trunc('month', public.user_local_date(now(), u.timezone))::date as local_month
      from public.recurring_expenses r
      join public.users u on u.id = r.user_id
     where r.active
       and extract(day from public.user_local_date(now(), u.timezone)) >= r.day_of_month
       and (
         r.last_run_month is null
         or r.last_run_month
            < date_trunc('month', public.user_local_date(now(), u.timezone))::date
       )
    -- Oldest first, so a backlog is created in the order it was owed.
    order by r.user_id, r.day_of_month
  loop
    -- Claim it. The WHERE repeats the condition from the query above on
    -- purpose: between the select and here, another run of this function may
    -- have taken the same row, and only one of them may insert.
    update public.recurring_expenses
       set last_run_month = due.local_month,
           updated_at = now()
     where id = due.id
       and (last_run_month is null or last_run_month < due.local_month);

    get diagnostics claimed = row_count;
    continue when claimed = 0;

    insert into public.expenses (
      user_id, category_id, name, currency, amount, spent_at, payment_method, recurring_id
    )
    values (
      due.user_id,
      due.category_id,
      due.name,
      due.currency,
      due.amount,
      -- Midday in the user's own timezone, on the day the repeat names.
      --
      -- Midday rather than midnight because the whole point of `spent_at` is
      -- which local day it falls on: 00:00 sits exactly on the boundary, so any
      -- timezone rule change, or a daylight-saving jump that skips the hour,
      -- could move the row into the day before or after. Midday is twelve hours
      -- from either edge and no jurisdiction shifts a clock that far.
      (
        (due.local_month + (due.day_of_month - 1) * interval '1 day' + interval '12 hours')
        at time zone due.timezone
      ),
      due.payment_method,
      due.id
    );

    created := created + 1;
  end loop;

  return created;
end;
$$;

comment on function public.create_due_recurring_expenses() is
  'Creates this month''s expense for every active repeat that is due and has not run yet, in each user''s own calendar. SECURITY DEFINER because the job precedes knowing which user it is acting for; takes no arguments and returns only a count, so it cannot be steered. Safe to run twice: each repeat is claimed by an UPDATE whose WHERE still requires last_run_month to be behind.';

revoke all on function public.create_due_recurring_expenses() from public;
grant execute on function public.create_due_recurring_expenses() to salary_app;

-- ---------------------------------------------------------------------------
-- Sweeping expired rows (PLAN M11), while the daily job is here anyway.
--
-- Sessions and password resets are the two tables that grow without bound and
-- whose old rows are worthless. Same reasoning for SECURITY DEFINER: these are
-- every account's rows, and the job is nobody.
-- ---------------------------------------------------------------------------
create or replace function public.delete_expired_auth_rows()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  removed integer := 0;
  batch integer;
begin
  delete from public.sessions where expires_at < now();
  get diagnostics batch = row_count;
  removed := removed + batch;

  -- A used or expired reset token is kept a day, long enough for "that link has
  -- already been used" to be answerable, then dropped.
  delete from public.password_resets
   where expires_at < now() - interval '1 day'
      or used_at < now() - interval '1 day';
  get diagnostics batch = row_count;
  removed := removed + batch;

  return removed;
end;
$$;

comment on function public.delete_expired_auth_rows() is
  'Deletes expired sessions and spent password-reset rows. SECURITY DEFINER for the same reason as create_due_recurring_expenses: the daily job acts for every account and none in particular.';

revoke all on function public.delete_expired_auth_rows() from public;
grant execute on function public.delete_expired_auth_rows() to salary_app;
