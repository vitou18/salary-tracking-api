import { withUser, type Sql, type Tx } from '../../lib/db';
import type { Currency } from '../../config/constants';
import { formatAmount, toNumeric } from '../../lib/money';
import { NotFoundError } from '../../lib/errors';
import { assertCategoryUsable } from '../categories/categories.service';
import type {
  CreateRecurringBody,
  RecurringQuery,
  RecurringResponse,
  UpdateRecurringBody,
} from './recurring.schema';

/**
 * Monthly repeats (PLAN 6.1).
 *
 * The job that acts on these lives in the database --
 * `create_due_recurring_expenses()`, added by drizzle/migrations/0003 -- because
 * it has to work across every account and the Worker connects as a role that
 * row-level security binds to one. This module is the CRUD in front of it, and
 * it is careful to express "is this due" with the *same* condition the function
 * uses, so `nextRunOn` on the screen and the expense the job creates cannot
 * disagree.
 */

interface RecurringRow {
  id: string;
  name: string;
  currency: Currency;
  amount: string;
  day_of_month: number;
  payment_method: RecurringResponse['paymentMethod'];
  active: boolean;
  last_run_month: string | null;
  next_run_on: string | null;
  category_id: string;
  category_name: string;
  category_color: string;
  category_archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * `next_run_on` restates the job's own due test, in SQL, against the user's
 * calendar:
 *
 *   due now  <=>  active and (last_run_month is null or last_run_month < this month)
 *
 * When that holds, the next expense is dated *this* month -- even if the day has
 * already passed, because the job back-fills it on its next run. When it does
 * not (this month is already claimed), it is next month's.
 *
 * `make_date` rather than adding an interval to a truncated date: the day is
 * 1-28, so the arithmetic is exact and there is no month-length edge to get
 * wrong.
 */
const RECURRING_COLUMNS = (tx: Tx) => tx`
  r.id, r.name, r.currency, r.amount, r.day_of_month, r.payment_method, r.active,
  to_char(r.last_run_month, 'YYYY-MM') as last_run_month,
  to_char(
    case
      when not r.active then null
      when r.last_run_month is null
        or r.last_run_month < date_trunc('month', public.user_local_date(now(), u.timezone))::date
      then make_date(
        extract(year  from public.user_local_date(now(), u.timezone))::int,
        extract(month from public.user_local_date(now(), u.timezone))::int,
        r.day_of_month
      )
      else make_date(
        extract(year  from public.user_local_date(now(), u.timezone))::int,
        extract(month from public.user_local_date(now(), u.timezone))::int,
        r.day_of_month
      ) + interval '1 month'
    end,
    'YYYY-MM-DD'
  ) as next_run_on,
  r.category_id, c.name as category_name, c.color as category_color,
  c.archived_at as category_archived_at,
  r.created_at, r.updated_at
`;

const RECURRING_FROM = (tx: Tx) => tx`
  from recurring_expenses r
  join categories c on c.id = r.category_id
  join users u on u.id = r.user_id
`;

function toResponse(row: RecurringRow): RecurringResponse {
  return {
    id: row.id,
    name: row.name,
    currency: row.currency,
    amount: formatAmount(row.amount, row.currency),
    dayOfMonth: row.day_of_month,
    paymentMethod: row.payment_method,
    active: row.active,
    lastRunMonth: row.last_run_month,
    nextRunOn: row.next_run_on,
    category: {
      id: row.category_id,
      name: row.category_name,
      color: row.category_color,
      archived: row.category_archived_at !== null,
    },
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listRecurring(
  sql: Sql,
  userId: string,
  query: RecurringQuery,
): Promise<RecurringResponse[]> {
  const rows = await withUser(
    sql,
    userId,
    (tx) => tx<RecurringRow[]>`
      select ${RECURRING_COLUMNS(tx)}
      ${RECURRING_FROM(tx)}
      where ${query.active === undefined ? tx`true` : tx`r.active = ${query.active}`}
      order by r.day_of_month, lower(r.name)
    `,
  );

  return rows.map(toResponse);
}

export async function getRecurring(
  sql: Sql,
  userId: string,
  id: string,
): Promise<RecurringResponse> {
  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<RecurringRow[]>`
      select ${RECURRING_COLUMNS(tx)} ${RECURRING_FROM(tx)} where r.id = ${id}
    `,
  );

  if (!row) throw new NotFoundError('repeat');

  return toResponse(row);
}

/**
 * **A new repeat never back-fills a day that has already arrived.**
 *
 * If today is the 17th and the repeat is for the 1st -- or for the 17th -- then
 * `last_run_month` is set to this month at creation, so the first expense it
 * creates is next month's. Without that, the daily job would see a repeat with
 * `last_run_month is null` whose day has passed and insert a backdated expense
 * the next morning: someone who sets up five repeats on the 17th would wake up
 * to five surprise entries, some of which they had already logged by hand.
 *
 * The rule is "strictly after today" rather than "after today" so that a repeat
 * created on its own due day does not fire hours later. Logging today's instance
 * by hand is one action; un-logging a surprise one is several.
 *
 * `user_local_date(now(), timezone)` again, not the server's date: on the 1st,
 * Phnom Penh and UTC are seven hours apart and would make opposite decisions.
 */
export async function createRecurring(
  sql: Sql,
  userId: string,
  input: CreateRecurringBody,
): Promise<RecurringResponse> {
  const [created] = await withUser(sql, userId, async (tx) => {
    await assertCategoryUsable(tx, input.categoryId);

    const [row] = await tx<{ id: string }[]>`
      insert into recurring_expenses (
        user_id, category_id, name, currency, amount, day_of_month,
        payment_method, active, last_run_month
      )
      select ${userId}, ${input.categoryId}, ${input.name}, ${input.currency},
             ${toNumeric({ amount: input.amount, currency: input.currency })},
             ${input.dayOfMonth}, ${input.paymentMethod}, ${input.active},
             case
               when ${input.dayOfMonth} <= extract(day from public.user_local_date(now(), u.timezone))
               then date_trunc('month', public.user_local_date(now(), u.timezone))::date
               else null
             end
        from users u
       where u.id = ${userId}
      returning id
    `;

    if (!row) throw new Error('insert into recurring_expenses returned no row');

    return tx<RecurringRow[]>`
      select ${RECURRING_COLUMNS(tx)} ${RECURRING_FROM(tx)} where r.id = ${row.id}
    `;
  });

  if (!created) throw new Error('repeat disappeared immediately after insert');

  return toResponse(created);
}

/**
 * Changing a repeat never touches `last_run_month`, so an edit cannot make this
 * month's expense happen twice or be skipped. Moving the day from the 1st to the
 * 20th after this month has run means the 20th starts applying next month --
 * which is the only answer that does not either duplicate or lose a month.
 */
export async function updateRecurring(
  sql: Sql,
  userId: string,
  id: string,
  input: UpdateRecurringBody,
): Promise<RecurringResponse> {
  const [row] = await withUser(sql, userId, async (tx) => {
    if (input.categoryId !== undefined) await assertCategoryUsable(tx, input.categoryId);

    const changes: Record<string, string | number | boolean> = {};

    if (input.categoryId !== undefined) changes.category_id = input.categoryId;
    if (input.name !== undefined) changes.name = input.name;
    if (input.dayOfMonth !== undefined) changes.day_of_month = input.dayOfMonth;
    if (input.paymentMethod !== undefined) changes.payment_method = input.paymentMethod;
    if (input.active !== undefined) changes.active = input.active;

    if (input.amount !== undefined && input.currency !== undefined) {
      changes.currency = input.currency;
      changes.amount = toNumeric({ amount: input.amount, currency: input.currency });
    }

    const updated = await tx<{ id: string }[]>`
      update recurring_expenses
         set ${tx(changes, ...Object.keys(changes))}, updated_at = now()
       where id = ${id}
      returning id
    `;

    if (updated.count === 0) throw new NotFoundError('repeat');

    return tx<RecurringRow[]>`
      select ${RECURRING_COLUMNS(tx)} ${RECURRING_FROM(tx)} where r.id = ${id}
    `;
  });

  if (!row) throw new NotFoundError('repeat');

  return toResponse(row);
}

/**
 * Deleting a repeat leaves the expenses it already created. `expenses.recurring_id`
 * is `on delete set null` for exactly this: the rule is gone, the spending
 * happened. Pausing with `active: false` is the way to stop a repeat while
 * keeping the rule itself.
 */
export async function deleteRecurring(sql: Sql, userId: string, id: string): Promise<void> {
  const deleted = await withUser(
    sql,
    userId,
    (tx) => tx`delete from recurring_expenses where id = ${id} returning id`,
  );

  if (deleted.count === 0) throw new NotFoundError('repeat');
}
