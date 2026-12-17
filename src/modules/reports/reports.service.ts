import { withUserSnapshot, type Sql, type Tx } from '../../lib/db';
import { CURRENCIES, type Currency } from '../../config/constants';
import {
  compareAmounts,
  divideAmount,
  formatAmount,
  subtractAmounts,
  toHundredths,
} from '../../lib/money';
import {
  currentMonthIn,
  datesInMonth,
  daysInMonth,
  monthsEndingWith,
  parseMonth,
  shiftMonth,
  type ParsedMonth,
} from '../../lib/dates';
import { NotFoundError, ValidationError } from '../../lib/errors';
import { selectExpenses, type ExpenseList } from '../expenses/expenses.service';
import type { ExpenseResponse } from '../expenses/expenses.schema';
import type {
  ExportQuery,
  HistoryQuery,
  HistoryResponse,
  MonthlyReportResponse,
} from './reports.schema';

/**
 * Reports (PLAN M8).
 *
 * **Nothing here computes a total.** Every figure comes from
 * `monthly_summary()`, the same function the dashboard reads, so "spent 635.25"
 * on the dashboard and "spent 635.25" in the report are literally the same
 * number from the same place. A report that re-derived its own sums would
 * eventually disagree with the screen the user was just looking at, and that is
 * the kind of bug nobody reports because they assume they misread it.
 *
 * What is here is the arranging: filling the gaps in a daily series, setting
 * this month's categories beside last month's, and writing rows out as CSV.
 *
 * Reads run in `withUserSnapshot` -- REPEATABLE READ -- for the same reason the
 * dashboard does: a report built from two months read a moment apart could
 * report a change that never happened.
 */

interface SummaryRow {
  currency: Currency;
  income: string | null;
  spent: string;
  expense_count: number;
  by_category: {
    categoryId: string;
    name: string;
    color: string;
    amount: string;
    count: number;
    budget: string | null;
    budgetCurrency: Currency;
  }[];
  by_day: { date: string; amount: string; count: number }[];
}

/**
 * The most rows one export may contain.
 *
 * A cap rather than a stream: a month of one person's spending is hundreds of
 * rows, and a Worker holding a database connection open to stream is a worse
 * trade than building a 50 KB string. Past the cap the request is **refused**
 * rather than truncated -- a CSV silently missing its last ten thousand rows is
 * worse than an error, because nothing about the file says it is incomplete.
 */
const MAX_EXPORT_ROWS = 10_000;

const summaryFor = (tx: Tx, userId: string, month: ParsedMonth) => tx<SummaryRow[]>`
  select currency, income, spent, expense_count::int as expense_count, by_category, by_day
    from monthly_summary(${userId}, ${month.firstDay})
`;

/** The month asked for, or the one the user is currently in. */
function resolveMonth(requested: string | undefined, timezone: string): ParsedMonth {
  const month = parseMonth(requested ?? currentMonthIn(timezone));

  // The query schema has already refused anything unparseable; this is the
  // guard for a future caller rather than for a request.
  if (!month) throw new NotFoundError('month');

  return month;
}

// ---------------------------------------------------------------------------
// /reports/monthly
// ---------------------------------------------------------------------------

export async function getMonthlyReport(
  sql: Sql,
  userId: string,
  timezone: string,
  requestedMonth: string | undefined,
): Promise<MonthlyReportResponse> {
  const month = resolveMonth(requestedMonth, timezone);
  const previous = shiftMonth(month, -1);

  return withUserSnapshot(sql, userId, async (tx) => {
    const [summaries, previousSummaries] = await Promise.all([
      summaryFor(tx, userId, month),
      // January 2000 has no previous month this app will talk about, so the
      // comparison is against nothing rather than against 1999.
      previous ? summaryFor(tx, userId, previous) : Promise.resolve([] as SummaryRow[]),
    ]);

    const totalDays = daysInMonth(month.year, month.monthOfYear);
    const allDates = datesInMonth(month);

    const currencies = [];

    for (const currency of CURRENCIES) {
      const summary = summaries.find((row) => row.currency === currency);
      const previousSummary = previousSummaries.find((row) => row.currency === currency);
      if (!summary) continue;

      const income = summary.income === null ? null : formatAmount(summary.income, currency);
      const spent = formatAmount(summary.spent, currency);
      const previousSpent = formatAmount(previousSummary?.spent ?? '0', currency);

      // Same rule as the dashboard: a currency with neither income nor spending
      // is left out, but one month of spending in it is enough to show it. The
      // previous month counts too -- a report whose comparison is the only
      // thing in a currency is still a report about that currency.
      if (
        income === null &&
        compareAmounts(spent, '0') === 0 &&
        compareAmounts(previousSpent, '0') === 0
      ) {
        continue;
      }

      const dailyLimit = income === null ? null : divideAmount(income, totalDays, currency);

      currencies.push({
        currency,
        income,
        spent,
        previousSpent,
        dailyLimit,
        expenseCount: summary.expense_count,
        byDay: fillDays(allDates, summary.by_day, dailyLimit, currency),
        byCategory: compareCategories(summary, previousSummary, currency),
      });
    }

    return {
      month: month.month,
      previousMonth: previous?.month ?? month.month,
      daysInMonth: totalDays,
      currencies,
    };
  });
}

/**
 * Every date of the month, with the days that had spending filled in.
 *
 * `monthly_summary` returns only the days something was spent, which is the
 * right thing for it to do -- but a chart drawing those points alone would
 * space them evenly and show a month with spending on the 3rd and the 28th as
 * two adjacent bars. Filling the gaps here, from a list of dates built from the
 * calendar, also means February is 28 or 29 days without anyone deciding which.
 */
function fillDays(
  allDates: string[],
  spent: SummaryRow['by_day'],
  dailyLimit: string | null,
  currency: Currency,
): { date: string; amount: string; count: number; overLimit: boolean }[] {
  const byDate = new Map(spent.map((day) => [day.date, day]));

  return allDates.map((date) => {
    const day = byDate.get(date);
    const amount = formatAmount(day?.amount ?? '0', currency);

    return {
      date,
      amount,
      count: day?.count ?? 0,
      overLimit: dailyLimit !== null && compareAmounts(amount, dailyLimit) > 0,
    };
  });
}

/**
 * This month's categories beside last month's, including the ones that only
 * appear in one of them.
 *
 * Keyed by category id rather than by name, so renaming a category mid-month
 * still compares it with itself.
 */
function compareCategories(
  summary: SummaryRow,
  previousSummary: SummaryRow | undefined,
  currency: Currency,
): MonthlyReportResponse['currencies'][number]['byCategory'] {
  const previousByCategory = new Map(
    (previousSummary?.by_category ?? []).map((entry) => [entry.categoryId, entry]),
  );

  const rows = summary.by_category.map((entry) => {
    const previous = previousByCategory.get(entry.categoryId);
    previousByCategory.delete(entry.categoryId);

    return toComparison(entry, previous?.amount ?? '0', currency);
  });

  // Whatever is left was spent last month and not this one. Its amount is zero
  // and its change is the whole of last month, negative -- which is exactly the
  // row someone opens a comparison to find.
  for (const previous of previousByCategory.values()) {
    rows.push(
      toComparison(
        { ...previous, amount: '0', count: 0, budget: previous.budget },
        previous.amount,
        currency,
      ),
    );
  }

  return rows.sort((a, b) => compareAmounts(b.amount, a.amount) || a.name.localeCompare(b.name));
}

function toComparison(
  entry: SummaryRow['by_category'][number],
  previousAmount: string,
  currency: Currency,
): MonthlyReportResponse['currencies'][number]['byCategory'][number] {
  const amount = formatAmount(entry.amount, currency);
  const previous = formatAmount(previousAmount, currency);
  const budget =
    entry.budget !== null && entry.budgetCurrency === currency
      ? formatAmount(entry.budget, currency)
      : null;

  return {
    categoryId: entry.categoryId,
    name: entry.name,
    color: entry.color,
    amount,
    count: entry.count,
    previousAmount: previous,
    change: subtractAmounts(amount, previous, currency),
    changePct: percentChange(amount, previous),
    budget,
    overBudget: budget !== null && compareAmounts(amount, budget) > 0,
  };
}

/**
 * The change as whole per cent, or `null` when there is nothing to compare
 * against.
 *
 * Null rather than 100, or 0, or Infinity: "up from nothing" genuinely has no
 * percentage, and every number one might put there is a lie a chart would then
 * draw. The UI shows "new" for a null, which is the true answer.
 *
 * Rounded to whole per cent because this is a label, not money -- and rounded
 * to nearest, unlike every amount in this codebase, because it is not an
 * allowance. Nobody overspends because a label said 11 % instead of 12 %.
 */
function percentChange(amount: string, previous: string): number | null {
  const before = toHundredths(previous);
  if (before === 0) return null;

  return Math.round(((toHundredths(amount) - before) / before) * 100);
}

// ---------------------------------------------------------------------------
// /reports/history
// ---------------------------------------------------------------------------

export async function getHistory(
  sql: Sql,
  userId: string,
  timezone: string,
  query: HistoryQuery,
): Promise<HistoryResponse> {
  const last = resolveMonth(query.endingWith, timezone);
  const months = monthsEndingWith(last, query.months);

  return withUserSnapshot(sql, userId, async (tx) => {
    // One round trip for the whole series, not one per month: the months are
    // passed as an array and `monthly_summary` is called once per element by
    // the lateral join. Six sequential queries over Hyperdrive would be six
    // times the latency for the same answer.
    const rows = await tx<(SummaryRow & { month: string })[]>`
      select to_char(m.month, 'YYYY-MM') as month,
             s.currency, s.income, s.spent, s.expense_count::int as expense_count,
             s.by_category, s.by_day
        from unnest(${months.map((month) => month.firstDay)}::date[]) as m(month)
        cross join lateral monthly_summary(${userId}, m.month) s
       order by m.month
    `;

    const currencies = CURRENCIES.flatMap((currency) => {
      const forCurrency = months.map((month) => {
        const row = rows.find(
          (entry) => entry.month === month.month && entry.currency === currency,
        );

        const income =
          row === undefined || row.income === null ? null : formatAmount(row.income, currency);
        const spent = formatAmount(row?.spent ?? '0', currency);

        return {
          month: month.month,
          income,
          spent,
          remaining: income === null ? null : subtractAmounts(income, spent, currency),
          expenseCount: row?.expense_count ?? 0,
        };
      });

      // A currency the user has never used in any of these months is left out
      // entirely, rather than drawn as a flat line along zero.
      const used = forCurrency.some(
        (entry) => entry.income !== null || compareAmounts(entry.spent, '0') !== 0,
      );

      return used ? [{ currency, months: forCurrency }] : [];
    });

    return { months: months.map((month) => month.month), currencies };
  });
}

// ---------------------------------------------------------------------------
// /reports/export
// ---------------------------------------------------------------------------

export interface ExportResult {
  expenses: ExpenseResponse[];
  /** For the download's filename: the month, or `all` when none was given. */
  scope: string;
}

export async function getExportRows(
  sql: Sql,
  userId: string,
  timezone: string,
  query: ExportQuery,
): Promise<ExportResult> {
  const month = query.month === undefined ? undefined : resolveMonth(query.month, timezone).month;

  return withUserSnapshot(sql, userId, async (tx) => {
    const page = await selectExpenses(tx, {
      month,
      categoryId: query.categoryId,
      currency: query.currency,
      q: query.q,
      page: 1,
      pageSize: MAX_EXPORT_ROWS,
      // Oldest first: a statement reads forwards, unlike a screen.
      sort: 'spentAt',
    });

    assertExportable(page);

    return { expenses: page.expenses, scope: month ?? 'all' };
  });
}

/**
 * Refuses an export that would be short of rows rather than returning one.
 *
 * `selectExpenses` reports the total the filters match alongside the page, so
 * this knows the difference between "10,000 rows" and "the first 10,000 of
 * more" -- which a truncated file could not tell anybody.
 */
function assertExportable(page: ExpenseList): void {
  if (page.total <= MAX_EXPORT_ROWS) return;

  throw new ValidationError(
    [
      {
        field: 'month',
        issue:
          `would export ${page.total} rows; an export holds at most ${MAX_EXPORT_ROWS}. ` +
          'Add a month, a category or a search and export it in parts.',
      },
    ],
    'That export is too large.',
  );
}

export { MAX_EXPORT_ROWS };
