import type { Tx } from '../../lib/db';
import { CURRENCIES, type Currency } from '../../config/constants';
import {
  compareAmounts,
  divideAmount,
  formatAmount,
  fromHundredths,
  subtractAmounts,
} from '../../lib/money';
import {
  currentMonthIn,
  daysInMonth,
  daysRemainingIn,
  todayIn,
  type ParsedMonth,
} from '../../lib/dates';

/**
 * One month's figures, per currency (PLAN section 6).
 *
 * **Why this module has no routes.** Three endpoints ask the same question and
 * must get the same answer: the dashboard shows these figures, `/alerts/current`
 * judges them against the alert rules, and the reports read the same totals. The
 * first version of that had the per-currency arithmetic written out inside
 * `getDashboard`, which meant `/alerts/current` either had to build an entire
 * home screen to find out whether a budget was over, or keep a second copy of
 * "what is this category's budget in this currency". A second copy is how a
 * banner and the screen behind it end up disagreeing in front of a user.
 *
 * So the figures live here, in one place, and the endpoints decide what to do
 * with them. There is nothing to mount.
 *
 * **The formulas, all of them** (PLAN section 6):
 *
 *   income        = the monthly_incomes row for this month and currency,
 *                   else income_settings.default_<currency>
 *   spent         = sum of this month's expenses in this currency
 *   remaining     = income - spent
 *   dailyLimit    = income / daysInMonth          (auto mode)
 *                 = alert_settings.daily_limit_custom_<currency>  (custom mode)
 *   safePerDay    = remaining / daysRemaining, floored at zero
 *
 * The first three come from `monthly_summary()`, the database function the
 * reports read too, so a figure on one screen and a figure on another cannot
 * drift. The last two are divisions whose divisor is a count of days in the
 * *user's* timezone, and they are done here, exactly, in integer hundredths;
 * see src/lib/money.ts.
 *
 * The query and the arithmetic are deliberately separate functions.
 * `buildMonthFigures` is pure, so the whole of PLAN section 6 can be tested
 * without a database, and the caller keeps the freedom to fetch the summary
 * alongside whatever else it needs in one round trip rather than after it.
 */

/** A row of `monthly_summary()`, one per currency the user has figures in. */
export interface SummaryRow {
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

/** Only the part of the alert settings the figures depend on. */
export interface DailyLimitSettings {
  dailyLimitMode: 'auto' | 'custom';
  dailyLimitCustom: Record<Currency, string | null>;
}

export interface CategoryFigures {
  categoryId: string;
  name: string;
  color: string;
  amount: string;
  count: number;
  /** The budget, or `null` when there is none **or it is in another currency**. */
  budget: string | null;
  overBudget: boolean;
}

export interface CurrencyFigures {
  currency: Currency;
  income: string | null;
  spent: string;
  remaining: string | null;
  spentToday: string;
  dailyLimit: string | null;
  safePerDay: string | null;
  expenseCount: number;
  byCategory: CategoryFigures[];
}

export interface MonthFigures {
  month: string;
  today: string;
  isCurrentMonth: boolean;
  daysInMonth: number;
  daysRemaining: number;
  currencies: CurrencyFigures[];
  /** Every day of the month, per currency — the reports' series (M8). */
  byDay: Record<Currency, { date: string; amount: string; count: number }[]>;
}

/**
 * The month's totals, straight from the database function.
 *
 * Call it inside a `withUser` or `withUserSnapshot` transaction: row-level
 * security has already cut every table down to one account, and the `userId`
 * argument is what `monthly_summary` resolves the timezone and the month
 * boundaries from.
 */
export const selectMonthSummary = (tx: Tx, userId: string, month: ParsedMonth) => tx<SummaryRow[]>`
  select currency, income, spent, expense_count::int as expense_count, by_category, by_day
    from monthly_summary(${userId}, ${month.firstDay})
`;

/**
 * The arithmetic, with no database and no clock of its own.
 *
 * `today` and the month comparison come from the caller's `timezone` rather
 * than the server's, which is the difference between "the 1st" to a user in
 * Phnom Penh and "the 1st" to a Worker in Singapore seven hours earlier.
 */
export function buildMonthFigures(
  rows: SummaryRow[],
  settings: DailyLimitSettings,
  timezone: string,
  month: ParsedMonth,
): MonthFigures {
  const today = todayIn(timezone);
  const isCurrentMonth = month.month === currentMonthIn(timezone);
  const totalDays = daysInMonth(month.year, month.monthOfYear);

  // `daysRemainingIn` returns the whole month when today is outside it, which
  // is right for a month still to come and wrong for one already gone -- a
  // past month has no days left to spread anything over.
  const remainingDays = isPast(month, today) ? 0 : daysRemainingIn(month, today);

  const currencies: CurrencyFigures[] = [];
  const byDay = {} as MonthFigures['byDay'];

  for (const currency of CURRENCIES) {
    const summary = rows.find((row) => row.currency === currency);
    byDay[currency] = summary?.by_day ?? [];
    if (!summary) continue;

    const income = summary.income === null ? null : formatAmount(summary.income, currency);
    const spent = formatAmount(summary.spent, currency);

    // A currency the user neither earns nor spends in is left out entirely,
    // rather than reported as a block of zeroes the UI would have to hide.
    // Spending with no income still appears -- real money went somewhere.
    if (income === null && compareAmounts(spent, '0') === 0) continue;

    const remaining = income === null ? null : subtractAmounts(income, spent, currency);

    const byCategory = summary.by_category.map((entry) => {
      // A budget in another currency is not this block's business: a $120 food
      // budget says nothing about riel spending.
      const budget =
        entry.budget !== null && entry.budgetCurrency === currency
          ? formatAmount(entry.budget, currency)
          : null;
      const amount = formatAmount(entry.amount, currency);

      return {
        categoryId: entry.categoryId,
        name: entry.name,
        color: entry.color,
        amount,
        count: entry.count,
        budget,
        overBudget: budget !== null && compareAmounts(amount, budget) > 0,
      };
    });

    // `by_day` is already grouped by the user's own calendar date, so today's
    // total is a lookup rather than a second query. Nothing today, or a month
    // that is not the current one, is "0".
    const spentToday = formatAmount(
      isCurrentMonth ? (summary.by_day.find((day) => day.date === today)?.amount ?? '0') : '0',
      currency,
    );

    currencies.push({
      currency,
      income,
      spent,
      remaining,
      spentToday,
      // Computed once and shared, so the figure the UI shows and the figure the
      // alert compares against are the same figure, not two calls that agree
      // today.
      dailyLimit: dailyLimitFor(currency, income, totalDays, settings),
      safePerDay: safePerDayFor(currency, remaining, remainingDays),
      expenseCount: summary.expense_count,
      byCategory,
    });
  }

  return {
    month: month.month,
    today,
    isCurrentMonth,
    daysInMonth: totalDays,
    daysRemaining: remainingDays,
    currencies,
    byDay,
  };
}

/**
 * `auto`: the month's income spread over the whole month, so the figure does
 * not move as the month goes on -- that is what `safePerDay` is for. `custom`:
 * what the user set, which may be nothing for a currency they do not budget in.
 */
function dailyLimitFor(
  currency: Currency,
  income: string | null,
  totalDays: number,
  settings: DailyLimitSettings,
): string | null {
  if (settings.dailyLimitMode === 'custom') return settings.dailyLimitCustom[currency];
  if (income === null) return null;

  return divideAmount(income, totalDays, currency);
}

/**
 * Floored at zero. Having overspent, "nothing is safe" is the honest answer; a
 * negative daily allowance is arithmetic nobody can act on.
 */
function safePerDayFor(
  currency: Currency,
  remaining: string | null,
  remainingDays: number,
): string | null {
  if (remaining === null || remainingDays <= 0) return null;
  if (compareAmounts(remaining, '0') <= 0) return fromHundredths(0, currency);

  return divideAmount(remaining, remainingDays, currency);
}

/** Whether the month is wholly behind the user's today. */
function isPast(month: ParsedMonth, today: string): boolean {
  return month.month < today.slice(0, 7);
}
