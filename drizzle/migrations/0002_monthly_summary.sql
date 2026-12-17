-- Phase 1.3 of PLAN.md: `monthly_summary(user, month)`.
--
-- The dashboard (M7) and the monthly report (M8) ask the same questions of the
-- same month. Answering them once, in one place, is what stops the two screens
-- disagreeing about a total -- and it is one round trip from the Worker instead
-- of four, which matters when every request has a CPU budget.
--
-- Everything is per currency and nothing is ever added across currencies
-- (PLAN section 2: conversion is out of scope).
--
-- Month boundaries are worked out in the user's own timezone, not the server's
-- (PLAN section 6), so spending at 23:59 on the last day of the month counts in
-- that month and not the next one.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The half-open instant range [start of month, start of next month) for a month
-- as that user experiences it. Half-open, so no row can fall in two months and
-- none can fall in neither.
create or replace function public.user_month_range(p_timezone text, p_month date)
returns table (starts_at timestamptz, ends_at timestamptz)
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select
    (date_trunc('month', p_month)::timestamp) at time zone p_timezone,
    (date_trunc('month', p_month)::timestamp + interval '1 month') at time zone p_timezone
$$;

comment on function public.user_month_range(text, date) is
  'Half-open instant range covering one calendar month in the given IANA timezone.';

-- Which calendar day an instant falls on for that user. Used to bucket spending
-- into the daily series the report draws.
create or replace function public.user_local_date(p_at timestamptz, p_timezone text)
returns date
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select (p_at at time zone p_timezone)::date
$$;

comment on function public.user_local_date(timestamptz, text) is
  'The calendar date an instant falls on in the given IANA timezone.';

-- ---------------------------------------------------------------------------
-- monthly_summary
-- ---------------------------------------------------------------------------

-- One row per currency. `by_category` and `by_day` come back as JSON because a
-- set-returning function cannot return nested sets, and the dashboard wants all
-- of it in a single trip.
--
-- `income` follows PLAN section 6: the `monthly_incomes` row for that month and
-- currency if there is one, otherwise the default from `income_settings`. A
-- currency with neither is reported as null rather than 0 -- "no income in
-- riel" and "earned nothing in riel this month" are different things, and the
-- UI shows a block only for a currency the user actually uses.
--
-- SECURITY INVOKER (the default): this is called inside `withUser()`, so
-- row-level security applies to every table it touches. It cannot be used to
-- read another account's month.
create or replace function public.monthly_summary(p_user_id uuid, p_month date)
returns table (
  currency public.currency,
  income numeric(14, 2),
  spent numeric(14, 2),
  expense_count bigint,
  by_category jsonb,
  by_day jsonb
)
language sql
stable
set search_path = public, pg_temp
as $$
  with settings as (
    select
      u.timezone,
      s.default_usd,
      s.default_khr
    from public.users u
    left join public.income_settings s on s.user_id = u.id
    where u.id = p_user_id
  ),
  bounds as (
    select r.starts_at, r.ends_at, st.timezone
    from settings st
    cross join lateral public.user_month_range(st.timezone, p_month) r
  ),
  -- Both currencies always appear, so the caller never has to guess whether a
  -- missing row means "no data" or "no such currency".
  currencies as (
    select unnest(enum_range(null::public.currency)) as currency
  ),
  month_income as (
    select
      c.currency,
      coalesce(
        (
          select mi.amount
          from public.monthly_incomes mi
          where mi.user_id = p_user_id
            and mi.month = date_trunc('month', p_month)::date
            and mi.currency = c.currency
        ),
        case c.currency
          when 'USD' then (select default_usd from settings)
          when 'KHR' then (select default_khr from settings)
        end
      ) as income
    from currencies c
  ),
  month_expenses as (
    select
      e.currency,
      e.category_id,
      e.amount,
      public.user_local_date(e.spent_at, b.timezone) as local_date
    from public.expenses e
    cross join bounds b
    where e.user_id = p_user_id
      and e.spent_at >= b.starts_at
      and e.spent_at < b.ends_at
  ),
  totals as (
    select
      c.currency,
      coalesce(sum(me.amount), 0)::numeric(14, 2) as spent,
      count(me.amount) as expense_count
    from currencies c
    left join month_expenses me on me.currency = c.currency
    group by c.currency
  ),
  per_category as (
    select
      me.currency,
      jsonb_agg(
        jsonb_build_object(
          'categoryId', me.category_id,
          'name', cat.name,
          'color', cat.color,
          'amount', me.total::text,
          'count', me.count,
          'budget', cat.monthly_budget::text,
          'budgetCurrency', cat.budget_currency
        )
        order by me.total desc
      ) as by_category
    from (
      select currency, category_id, sum(amount)::numeric(14, 2) as total, count(*) as count
      from month_expenses
      group by currency, category_id
    ) me
    -- Archived categories are joined too: an old report must keep the name and
    -- colour it was filed under (PLAN section 6).
    join public.categories cat on cat.id = me.category_id
    group by me.currency
  ),
  per_day as (
    select
      me.currency,
      jsonb_agg(
        jsonb_build_object('date', me.local_date, 'amount', me.total::text, 'count', me.count)
        order by me.local_date
      ) as by_day
    from (
      select currency, local_date, sum(amount)::numeric(14, 2) as total, count(*) as count
      from month_expenses
      group by currency, local_date
    ) me
    group by me.currency
  )
  select
    c.currency,
    mi.income,
    t.spent,
    t.expense_count,
    coalesce(pc.by_category, '[]'::jsonb),
    coalesce(pd.by_day, '[]'::jsonb)
  from currencies c
  join month_income mi on mi.currency = c.currency
  join totals t on t.currency = c.currency
  left join per_category pc on pc.currency = c.currency
  left join per_day pd on pd.currency = c.currency
  order by c.currency
$$;

comment on function public.monthly_summary(uuid, date) is
  'Income, spending, per-category and per-day totals for one month, one row per currency. Month and day boundaries use the user timezone. SECURITY INVOKER, so RLS applies.';

revoke all on function public.monthly_summary(uuid, date) from public;
grant execute on function public.monthly_summary(uuid, date) to salary_app;

revoke all on function public.user_month_range(text, date) from public;
grant execute on function public.user_month_range(text, date) to salary_app;

revoke all on function public.user_local_date(timestamptz, text) from public;
grant execute on function public.user_local_date(timestamptz, text) to salary_app;
