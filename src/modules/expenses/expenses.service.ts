import { withUser, type Sql, type Tx } from '../../lib/db';
import type { Currency } from '../../config/constants';
import { formatAmount, toNumeric } from '../../lib/money';
import { parseMonth } from '../../lib/dates';
import { NotFoundError } from '../../lib/errors';
import { assertCategoryUsable } from '../categories/categories.service';
import type {
  CreateExpenseBody,
  ExpenseResponse,
  ExpenseSort,
  ExpensesQuery,
  UpdateExpenseBody,
} from './expenses.schema';

/**
 * Spending (PLAN M6).
 *
 * **Timezones are Postgres's job here, not JavaScript's.** Which month an
 * expense belongs to, and which day it falls on, both come from the functions
 * migration 0002 added -- `user_month_range(timezone, month)` and
 * `user_local_date(spent_at, timezone)`. The reports (M8) and the dashboard
 * (M7) call the same two, so a day that shows in a list and a day that shows in
 * a chart cannot drift apart. Working a month's boundaries out in the Worker
 * and sending instants would put the rule in two places, and the second one
 * would eventually be wrong.
 *
 * Every function runs inside `withUser`, so row-level security has already cut
 * the table down to one account before any `where` here is considered.
 */

interface ExpenseRow {
  id: string;
  name: string;
  currency: Currency;
  amount: string;
  spent_at: Date;
  local_date: string;
  local_time: string;
  payment_method: ExpenseResponse['paymentMethod'];
  note: string | null;
  category_id: string;
  category_name: string;
  category_color: string;
  category_archived_at: Date | null;
  recurring_id: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * The columns and the joins every read shares, so a list row and a
 * single-expense row are the same shape and the category never has to be
 * fetched separately. They are two fragments rather than one because the list
 * adds `count(*) over ()` to the select list, which has to go *before* `from`.
 *
 * `local_date` and `local_time` are computed rather than stored. Storing them
 * would be a second copy of the truth that goes stale the moment a user
 * changes their timezone, and the whole point of `spent_at timestamptz` is
 * that the instant is the fact. Both apply the same `at time zone` shift -
 * `user_local_date` is that shift cast to a date - so they cannot disagree
 * about which day the clock reading belongs to.
 */
const EXPENSE_COLUMNS = (tx: Tx) => tx`
  e.id, e.name, e.currency, e.amount, e.spent_at,
  to_char(public.user_local_date(e.spent_at, u.timezone), 'YYYY-MM-DD') as local_date,
  to_char(e.spent_at at time zone u.timezone, 'HH24:MI') as local_time,
  e.payment_method, e.note,
  e.category_id, c.name as category_name, c.color as category_color,
  c.archived_at as category_archived_at,
  e.recurring_id, e.created_at, e.updated_at
`;

/**
 * The join to `categories` is plain, not left: `expenses_category_fk` is
 * `not null` and `on delete restrict`, so an expense without a category cannot
 * exist. A left join would quietly tolerate the impossible and hand the UI a
 * row with no colour to draw. `users` is joined for the timezone, and row-level
 * security has already reduced that table to this one user.
 */
const EXPENSE_FROM = (tx: Tx) => tx`
  from expenses e
  join categories c on c.id = e.category_id
  join users u on u.id = e.user_id
`;

function toResponse(row: ExpenseRow): ExpenseResponse {
  return {
    id: row.id,
    name: row.name,
    currency: row.currency,
    amount: formatAmount(row.amount, row.currency),
    spentAt: row.spent_at.toISOString(),
    localDate: row.local_date,
    localTime: row.local_time,
    paymentMethod: row.payment_method,
    note: row.note,
    category: {
      id: row.category_id,
      name: row.category_name,
      color: row.category_color,
      archived: row.category_archived_at !== null,
    },
    recurringId: row.recurring_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * The column each `sort` value orders by, and in which direction.
 *
 * A lookup table rather than string assembly: `sort` is already narrowed to
 * this list by Zod, but an ORDER BY built by concatenation is the one place in
 * this codebase where a future "just add a field" would reach straight into
 * SQL. postgres.js cannot bind an identifier in `order by`, so the safety has
 * to come from the value never being user text in the first place.
 */
const SORT_COLUMNS: Record<ExpenseSort, { column: string; descending: boolean }> = {
  spentAt: { column: 'e.spent_at', descending: false },
  '-spentAt': { column: 'e.spent_at', descending: true },
  amount: { column: 'e.amount', descending: false },
  '-amount': { column: 'e.amount', descending: true },
  name: { column: 'lower(e.name)', descending: false },
  '-name': { column: 'lower(e.name)', descending: true },
  createdAt: { column: 'e.created_at', descending: false },
  '-createdAt': { column: 'e.created_at', descending: true },
};

function orderBy(tx: Tx, sort: ExpenseSort) {
  const { column, descending } = SORT_COLUMNS[sort];

  // `e.id` last, always. Without a unique tiebreaker two expenses with the same
  // timestamp can come back in either order between requests, which means page 2
  // can repeat a row from page 1 or skip one -- the classic unstable-pagination
  // bug, and an unpleasant one because it only shows up with real data.
  return descending
    ? tx`order by ${tx.unsafe(column)} desc nulls last, e.id desc`
    : tx`order by ${tx.unsafe(column)} asc nulls last, e.id asc`;
}

export interface ExpenseList {
  expenses: ExpenseResponse[];
  total: number;
}

/**
 * What `selectExpenses` can filter on: the public query, plus one field that is
 * deliberately *not* public.
 *
 * `localDate` is not in `expensesQuerySchema`, so no request can set it. It
 * exists for the dashboard's "today's items", which needs one calendar day in
 * the user's timezone. It is left off the public endpoint because `?month=`
 * plus client-side filtering already answers every version of the question a UI
 * asks, and a second date parameter would need its own rules about how it
 * interacts with `month` -- rules nobody has asked for.
 */
export interface ExpenseFilters extends ExpensesQuery {
  /** A calendar day in the user's timezone, `YYYY-MM-DD`. Internal. */
  localDate?: string;
}

export async function listExpenses(
  sql: Sql,
  userId: string,
  query: ExpensesQuery,
): Promise<ExpenseList> {
  return withUser(sql, userId, (tx) => selectExpenses(tx, query));
}

/**
 * The list, inside a transaction the caller already has open.
 *
 * Exported for the dashboard (M7), which needs today's items and the recent
 * ones alongside the month's totals and must read them all from one consistent
 * snapshot -- and which should not reimplement the expense shape to do it.
 * Anything that already knows which user it is acting for calls this; anything
 * holding only a client calls `listExpenses`.
 */
export async function selectExpenses(tx: Tx, query: ExpenseFilters): Promise<ExpenseList> {
  const month = query.month ? parseMonth(query.month) : null;
  const offset = (query.page - 1) * query.pageSize;

  const rows = await tx<(ExpenseRow & { total: number })[]>`
      select ${EXPENSE_COLUMNS(tx)},
             -- One window count rather than a second query: the UI needs the
             -- total to draw the pager, and running the filters twice would let
             -- the count and the rows disagree if something were inserted in
             -- between.
             -- ::int because count() is bigint, which postgres.js returns as a
             -- string -- and meta.total is a number in the envelope.
             (count(*) over ())::int as total
      ${EXPENSE_FROM(tx)}
      where ${
        month
          ? tx`e.spent_at >= (select starts_at from public.user_month_range(u.timezone, ${month.firstDay}))
           and e.spent_at <  (select ends_at   from public.user_month_range(u.timezone, ${month.firstDay}))`
          : tx`true`
      }
        and ${
          // Internal; see `ExpenseFilters`. The same function the response's
          // `localDate` is computed with, so "today's items" and an item that
          // says today can never be two different days.
          query.localDate
            ? tx`public.user_local_date(e.spent_at, u.timezone) = ${query.localDate}`
            : tx`true`
        }
        and ${query.categoryId ? tx`e.category_id = ${query.categoryId}` : tx`true`}
        and ${query.currency ? tx`e.currency = ${query.currency}` : tx`true`}
        and ${
          // `lower(e.name) like lower(...)`, not `e.name ilike ...`: the trigram
          // index is on the expression `lower(name)`, and the planner only uses
          // it for a predicate written the same way.
          query.q ? tx`lower(e.name) like lower(${`%${escapeLike(query.q)}%`})` : tx`true`
        }
      ${orderBy(tx, query.sort)}
      limit ${query.pageSize} offset ${offset}
    `;

  return {
    expenses: rows.map(toResponse),
    // No rows means no matches, which is a total of zero -- `count(*) over ()`
    // has nothing to report when the result set is empty.
    total: rows[0]?.total ?? 0,
  };
}

export async function getExpense(sql: Sql, userId: string, id: string): Promise<ExpenseResponse> {
  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<ExpenseRow[]>`select ${EXPENSE_COLUMNS(tx)} ${EXPENSE_FROM(tx)} where e.id = ${id}`,
  );

  if (!row) throw new NotFoundError('expense');

  return toResponse(row);
}

export async function createExpense(
  sql: Sql,
  userId: string,
  input: CreateExpenseBody,
): Promise<ExpenseResponse> {
  const [created] = await withUser(sql, userId, async (tx) => {
    // The composite foreign key stops this pointing at *another user's*
    // category, but says nothing about archived. A picker should not have
    // offered one, so this is for hand-written requests and stale screens.
    await assertCategoryUsable(tx, input.categoryId);

    const [row] = await tx<{ id: string }[]>`
      insert into expenses (
        user_id, category_id, name, currency, amount, spent_at, payment_method, note
      )
      values (
        ${userId}, ${input.categoryId}, ${input.name}, ${input.currency},
        ${toNumeric({ amount: input.amount, currency: input.currency })},
        -- Left out, the column default now() stands. coalesce rather than
        -- branching in JavaScript so there is one statement either way.
        coalesce(${input.spentAt ?? null}::timestamptz, now()),
        ${input.paymentMethod}, ${input.note}
      )
      returning id
    `;

    if (!row) throw new Error('insert into expenses returned no row');

    return tx<
      ExpenseRow[]
    >`select ${EXPENSE_COLUMNS(tx)} ${EXPENSE_FROM(tx)} where e.id = ${row.id}`;
  });

  if (!created) throw new Error('expense disappeared immediately after insert');

  return toResponse(created);
}

export async function updateExpense(
  sql: Sql,
  userId: string,
  id: string,
  input: UpdateExpenseBody,
): Promise<ExpenseResponse> {
  const [row] = await withUser(sql, userId, async (tx) => {
    if (input.categoryId !== undefined) await assertCategoryUsable(tx, input.categoryId);

    // Only the columns the body named, so a field left out is left alone.
    // `${tx(object, ...keys)}` renders `"col" = $1, ...` with the values bound;
    // nothing here is assembled as SQL text.
    const changes: Record<string, string | null> = {};

    if (input.categoryId !== undefined) changes.category_id = input.categoryId;
    if (input.name !== undefined) changes.name = input.name;
    if (input.spentAt !== undefined) changes.spent_at = input.spentAt;
    if (input.paymentMethod !== undefined) changes.payment_method = input.paymentMethod;
    if (input.note !== undefined) changes.note = input.note ?? null;

    // Validated as a pair -- see `updateExpenseBodySchema`.
    if (input.amount !== undefined && input.currency !== undefined) {
      changes.currency = input.currency;
      changes.amount = toNumeric({ amount: input.amount, currency: input.currency });
    }

    const updated = await tx<{ id: string }[]>`
      update expenses
         set ${tx(changes, ...Object.keys(changes))}, updated_at = now()
       where id = ${id}
      returning id
    `;

    if (updated.count === 0) throw new NotFoundError('expense');

    // A separate statement, not a data-modifying CTE: the main query of a
    // `with ... as (update ...)` reads the snapshot from before the update, so
    // the row would come back with its old values. A transaction does see its
    // own earlier statements.
    return tx<ExpenseRow[]>`select ${EXPENSE_COLUMNS(tx)} ${EXPENSE_FROM(tx)} where e.id = ${id}`;
  });

  if (!row) throw new NotFoundError('expense');

  return toResponse(row);
}

/**
 * Deleted outright, not archived. A category is archived because old reports
 * still have to name it; an expense *is* the history, so removing one is the
 * user saying it never happened -- a duplicate, or a mistake. There is nothing
 * left pointing at it afterwards.
 */
export async function deleteExpense(sql: Sql, userId: string, id: string): Promise<void> {
  const deleted = await withUser(
    sql,
    userId,
    (tx) => tx`delete from expenses where id = ${id} returning id`,
  );

  if (deleted.count === 0) throw new NotFoundError('expense');
}

/**
 * `%` and `_` are wildcards to `ilike`, so a search for `50%` would otherwise
 * match anything starting with "50". Backslash first, or it would escape the
 * escapes added after it.
 *
 * postgres.js binds the pattern as a parameter either way -- this is about the
 * search meaning what the user typed, not about injection.
 */
function escapeLike(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/[%_]/g, (char) => `\\${char}`);
}
