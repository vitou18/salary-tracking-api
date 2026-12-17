import { withUser, type Sql, type Tx } from '../../lib/db';
import { CURRENCIES, type Currency } from '../../config/constants';
import { formatAmount, toNumeric } from '../../lib/money';
import type { ParsedMonth } from '../../lib/dates';
import { NotFoundError } from '../../lib/errors';
import type {
  IncomeSettingsResponse,
  MonthlyIncomeResponse,
  PutIncomeSettingsBody,
  PutMonthlyIncomeBody,
  ResolvedIncomeResponse,
} from './income.schema';

/**
 * Income (PLAN M4).
 *
 * **The one rule everything else depends on**, from PLAN section 6:
 *
 *   income for a month, per currency
 *     = the `monthly_incomes` row for that month and currency,
 *       else `income_settings.default_<currency>`
 *
 * `getIncomeForMonth` is that rule, and it is the only place it is written.
 * The dashboard (M7), the reports (M8) and the daily limit (M9) all call it
 * rather than joining the two tables themselves -- otherwise "what did I earn in
 * December" would have four implementations and eventually four answers.
 *
 * Every function here runs inside `withUser`, so row-level security decides
 * which rows exist before any of this does.
 */

interface SettingsRow {
  mode: IncomeSettingsResponse['mode'];
  default_usd: string | null;
  default_khr: string | null;
  payday: number;
  updated_at: Date;
}

interface MonthlyRow {
  month: string;
  currency: Currency;
  amount: string;
  note: string | null;
}

/** The settings column each currency's default lives in. */
const DEFAULT_COLUMN: Record<Currency, 'default_usd' | 'default_khr'> = {
  USD: 'default_usd',
  KHR: 'default_khr',
};

function toSettingsResponse(row: SettingsRow): IncomeSettingsResponse {
  return {
    mode: row.mode,
    payday: row.payday,
    // A null column is a currency the user does not earn in, so it is left out
    // rather than reported as "0".
    defaults: CURRENCIES.flatMap((currency) => {
      const value = row[DEFAULT_COLUMN[currency]];
      return value === null ? [] : [{ currency, amount: formatAmount(value, currency) }];
    }),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function getIncomeSettings(sql: Sql, userId: string): Promise<IncomeSettingsResponse> {
  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<SettingsRow[]>`
      select mode, default_usd, default_khr, payday, updated_at from income_settings
    `,
  );

  // Register creates this row in the same transaction as the account, so its
  // absence is not a case to handle gracefully -- it is a broken account, and
  // saying so beats inventing defaults that would then be saved back.
  if (!row) throw new NotFoundError('income settings');

  return toSettingsResponse(row);
}

/**
 * `PUT`: the body replaces the whole setting. A currency missing from
 * `defaults` is set back to null, which is how "I no longer earn in riel" is
 * expressed.
 */
export async function putIncomeSettings(
  sql: Sql,
  userId: string,
  input: PutIncomeSettingsBody,
): Promise<IncomeSettingsResponse> {
  const byCurrency = new Map(input.defaults.map((entry) => [entry.currency, entry]));

  const amountFor = (currency: Currency): string | null => {
    const entry = byCurrency.get(currency);
    return entry ? toNumeric(entry) : null;
  };

  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<SettingsRow[]>`
      update income_settings
         set mode = ${input.mode},
             payday = ${input.payday},
             default_usd = ${amountFor('USD')},
             default_khr = ${amountFor('KHR')},
             updated_at = now()
       returning mode, default_usd, default_khr, payday, updated_at
    `,
  );

  if (!row) throw new NotFoundError('income settings');

  return toSettingsResponse(row);
}

/**
 * The overrides for one year, oldest month first. Months with no override are
 * simply absent: the UI fills those in from the defaults, or calls
 * `getIncomeForMonth` for the resolved figure.
 */
export async function listMonthlyIncomes(
  sql: Sql,
  userId: string,
  year: number,
): Promise<MonthlyIncomeResponse[]> {
  const rows = await withUser(
    sql,
    userId,
    // `month` is a `date`; `to_char` keeps the YYYY-MM-DD it comes back as from
    // depending on how the driver renders a date.
    (tx) => tx<MonthlyRow[]>`
      select to_char(month, 'YYYY-MM') as month, currency, amount, note
        from monthly_incomes
       where month >= make_date(${year}, 1, 1)
         and month < make_date(${year + 1}, 1, 1)
       order by month, currency
    `,
  );

  return groupByMonth(rows);
}

export async function getMonthlyIncome(
  sql: Sql,
  userId: string,
  month: ParsedMonth,
): Promise<MonthlyIncomeResponse> {
  const rows = await withUser(
    sql,
    userId,
    (tx) => tx<MonthlyRow[]>`
      select to_char(month, 'YYYY-MM') as month, currency, amount, note
        from monthly_incomes
       where month = ${month.firstDay}
       order by currency
    `,
  );

  if (rows.length === 0) throw new NotFoundError('override for that month');

  return groupByMonth(rows)[0] as MonthlyIncomeResponse;
}

/**
 * `PUT`: the body replaces this month's overrides outright. A currency left out
 * loses its override and falls back to the default, which is the same thing
 * `DELETE` does for every currency at once.
 *
 * Delete-then-insert rather than an upsert because the delete is what makes a
 * missing currency fall back. Both run in one transaction, so no request ever
 * sees a month halfway through being rewritten.
 */
export async function putMonthlyIncome(
  sql: Sql,
  userId: string,
  month: ParsedMonth,
  input: PutMonthlyIncomeBody,
): Promise<MonthlyIncomeResponse> {
  const rows = await withUser(sql, userId, async (tx) => {
    await tx`delete from monthly_incomes where month = ${month.firstDay}`;

    await tx`
      insert into monthly_incomes ${tx(
        input.amounts.map((entry) => ({
          user_id: userId,
          month: month.firstDay,
          currency: entry.currency,
          amount: toNumeric(entry),
          note: entry.note,
        })),
        'user_id',
        'month',
        'currency',
        'amount',
        'note',
      )}
    `;

    return tx<MonthlyRow[]>`
      select to_char(month, 'YYYY-MM') as month, currency, amount, note
        from monthly_incomes
       where month = ${month.firstDay}
       order by currency
    `;
  });

  return groupByMonth(rows)[0] as MonthlyIncomeResponse;
}

/** Removes every override for a month, so it falls back to the defaults. */
export async function deleteMonthlyIncome(
  sql: Sql,
  userId: string,
  month: ParsedMonth,
): Promise<void> {
  const deleted = await withUser(
    sql,
    userId,
    (tx) => tx`delete from monthly_incomes where month = ${month.firstDay} returning id`,
  );

  // 404 rather than a silent 204: the UI is deleting something it has just
  // listed, so nothing there is a sign the two disagree.
  if (deleted.count === 0) throw new NotFoundError('override for that month');
}

/**
 * **The formula.** What one currency's income actually is for one month, and
 * where the figure came from.
 *
 * Takes a transaction rather than a client, so a caller that already has one
 * open -- the dashboard, assembling a whole month in one go -- does not pay
 * another round trip or risk reading a different state halfway through.
 *
 * Returns `null` when the user records no income in that currency at all:
 * neither an override nor a default. That is not zero. A report shows no USD
 * block at all rather than "$0.00 of $0.00 spent", which would look like a bug.
 */
export async function getIncomeForMonth(
  tx: Tx,
  month: ParsedMonth,
  currency: Currency,
): Promise<{ amount: string; source: 'override' | 'default' } | null> {
  // The formula, as one statement: both candidates are gathered, the override
  // is ranked first, and `limit 1` takes whichever survives. One round trip,
  // and no branching in JavaScript that could drift from the SQL the reports
  // use.
  //
  // `order by rank` is doing real work here -- `union all` says nothing about
  // which branch comes out first, and relying on the order Postgres happens to
  // produce today would make the default win at random.
  const [row] = await tx<{ amount: string | null; source: string }[]>`
    select amount, source from (
      select amount, 'override' as source, 1 as rank
        from monthly_incomes
       where month = ${month.firstDay} and currency = ${currency}
      union all
      select ${tx(DEFAULT_COLUMN[currency])} as amount, 'default' as source, 2 as rank
        from income_settings
    ) candidates
    order by rank
    limit 1
  `;

  if (!row || row.amount === null) return null;

  return {
    amount: formatAmount(row.amount, currency),
    source: row.source === 'override' ? 'override' : 'default',
  };
}

/** Every currency's resolved income for a month, for `GET /income/{month}`. */
export async function resolveIncomeForMonth(
  sql: Sql,
  userId: string,
  month: ParsedMonth,
): Promise<ResolvedIncomeResponse> {
  const amounts = await withUser(sql, userId, async (tx) => {
    const resolved = [];

    for (const currency of CURRENCIES) {
      const income = await getIncomeForMonth(tx, month, currency);
      if (income) resolved.push({ currency, ...income });
    }

    return resolved;
  });

  return { month: month.month, amounts };
}

/** Collapses one row per (month, currency) into one object per month. */
function groupByMonth(rows: MonthlyRow[]): MonthlyIncomeResponse[] {
  const months = new Map<string, MonthlyIncomeResponse>();

  for (const row of rows) {
    let entry = months.get(row.month);
    if (!entry) {
      entry = { month: row.month, amounts: [] };
      months.set(row.month, entry);
    }

    entry.amounts.push({
      currency: row.currency,
      amount: formatAmount(row.amount, row.currency),
      note: row.note,
    });
  }

  return [...months.values()];
}
