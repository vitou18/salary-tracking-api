import { withUserSnapshot, type Sql } from '../../lib/db';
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
  parseMonth,
  todayIn,
  type ParsedMonth,
} from '../../lib/dates';
import { NotFoundError } from '../../lib/errors';
import { selectExpenses } from '../expenses/expenses.service';
import { evaluateAlerts, getAlertSettings, type AlertInput } from '../alerts/alerts.service';
import type { DashboardResponse } from './dashboard.schema';

/**
 * The dashboard (PLAN M7).
 *
 * **The formulas, all of them, in one place** (PLAN section 6):
 *
 *   income        = the monthly_incomes row for this month and currency,
 *                   else income_settings.default_<currency>
 *   spent         = sum of this month's expenses in this currency
 *   remaining     = income - spent
 *   dailyLimit    = income / daysInMonth          (auto mode)
 *                 = alert_settings.daily_limit_custom_<currency>  (custom mode)
 *   safePerDay    = remaining / daysRemaining, floored at zero
 *
 * The first three come from `monthly_summary()`, which is where they already
 * lived -- the reports (M8) call the same function, so a figure here and a
 * figure there cannot drift. The last two are divisions whose divisor is a count
 * of days in the *user's* timezone, and they are done here, exactly, in integer
 * hundredths; see src/lib/money.ts.
 *
 * Everything runs in one `withUserSnapshot` transaction -- REPEATABLE READ, so
 * every statement sees the same instant. Not for speed, for agreement: the
 * default READ COMMITTED takes a fresh snapshot per statement, so the totals,
 * today's items and the recent list could land either side of an expense logged
 * between them and report a `spent` that does not match the list beneath it. A
 * dashboard that does not add up is worse than a slow one, and that particular
 * bug is one nobody would ever reproduce on purpose.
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

/** How many recent items the dashboard carries. */
const RECENT_LIMIT = 10;

export async function getDashboard(
  sql: Sql,
  userId: string,
  timezone: string,
  requestedMonth: string | undefined,
): Promise<DashboardResponse> {
  const today = todayIn(timezone);
  const month = parseMonth(requestedMonth ?? currentMonthIn(timezone));

  // The query schema has already refused anything unparseable, and
  // `currentMonthIn` cannot produce a bad month, so this is unreachable --
  // thrown rather than asserted so a future caller finds out loudly.
  if (!month) throw new NotFoundError('month');

  return withUserSnapshot(sql, userId, async (tx) => {
    const [summaries, settings, todayItems, recent] = await Promise.all([
      tx<SummaryRow[]>`
        select currency, income, spent, expense_count::int as expense_count, by_category, by_day
          from monthly_summary(${userId}, ${month.firstDay})
      `,
      getAlertSettings(tx),
      // Today's items, by the user's calendar. Scoped to the month being shown
      // as well, so a dashboard for a past month shows an empty list rather
      // than today's spending under a December heading.
      selectExpenses(tx, {
        month: month.month,
        page: 1,
        pageSize: 100,
        sort: '-spentAt',
        localDate: today,
      }),
      selectExpenses(tx, {
        month: month.month,
        page: 1,
        pageSize: RECENT_LIMIT,
        sort: '-spentAt',
      }),
    ]);

    const isCurrentMonth = month.month === currentMonthIn(timezone);
    const totalDays = daysInMonth(month.year, month.monthOfYear);
    // `daysRemainingIn` returns the whole month when today is outside it, which
    // is right for a month still to come and wrong for one already gone -- a
    // past month has no days left to spread anything over.
    const remainingDays = isPast(month, today) ? 0 : daysRemainingIn(month, today);

    const blocks = [];
    const alertInputs: AlertInput[] = [];

    for (const currency of CURRENCIES) {
      const summary = summaries.find((row) => row.currency === currency);
      if (!summary) continue;

      const income = summary.income === null ? null : formatAmount(summary.income, currency);
      const spent = formatAmount(summary.spent, currency);

      // A currency the user neither earns nor spends in is left out entirely,
      // rather than reported as a block of zeroes the UI would have to hide.
      // Spending with no income still appears -- real money went somewhere.
      if (income === null && compareAmounts(spent, '0') === 0) continue;

      const remaining = income === null ? null : subtractAmounts(income, spent, currency);

      const byCategory = summary.by_category.map((entry) => {
        // A budget in another currency is not this block's business: a $120
        // food budget says nothing about riel spending.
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

      // Computed once and shared, so the figure the UI shows and the figure the
      // alert compares against are the same figure, not two calls that agree
      // today.
      const dailyLimit = dailyLimitFor(currency, income, totalDays, settings);

      blocks.push({
        currency,
        income,
        spent,
        remaining,
        spentToday,
        dailyLimit,
        safePerDay: safePerDayFor(currency, remaining, remainingDays),
        expenseCount: summary.expense_count,
        byCategory,
      });

      alertInputs.push({
        currency,
        income,
        spent,
        spentToday,
        dailyLimit,
        // Only categories whose budget is in this currency can be over it.
        categories: byCategory
          .filter((entry) => entry.budget !== null)
          .map((entry) => ({
            categoryId: entry.categoryId,
            name: entry.name,
            amount: entry.amount,
            budget: entry.budget,
          })),
      });
    }

    return {
      month: month.month,
      today,
      isCurrentMonth,
      daysInMonth: totalDays,
      daysRemaining: remainingDays,
      currencies: blocks,
      todayItems: todayItems.expenses,
      recent: recent.expenses,
      alerts: evaluateAlerts(settings, alertInputs),
    };
  });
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
  settings: {
    dailyLimitMode: 'auto' | 'custom';
    dailyLimitCustom: Record<Currency, string | null>;
  },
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
