import { withUser, withUserSnapshot, type Sql, type Tx } from '../../lib/db';
import type { Currency } from '../../config/constants';
import { CURRENCIES } from '../../config/constants';
import { compareAmounts, formatAmount, percentOfAmount, toNumeric } from '../../lib/money';
import { currentMonthIn, parseMonth } from '../../lib/dates';
import { NotFoundError } from '../../lib/errors';
import { buildMonthFigures, selectMonthSummary, type MonthFigures } from '../summary/month-figures';
import type {
  Alert,
  AlertSettingsResponse,
  CurrentAlertsResponse,
  PutAlertSettingsBody,
} from './alerts.schema';

/**
 * The alert rules (PLAN section 6 and 9.1), in one place.
 *
 * The dashboard (M7) shows these; `GET /alerts/current` (M9) returns the same
 * list, from this same evaluator over figures built by the same
 * `buildMonthFigures`. Neither recomputes them -- "am I over budget" having two
 * implementations is how a banner and a screen end up disagreeing in front of a
 * user.
 *
 * **Nothing is stored.** An alert is a fact about the figures as they are right
 * now, derived on the way out. There is no alerts table, nothing to mark as
 * read, and no way for a stale row to claim an over-budget that was fixed an
 * hour ago.
 */

interface AlertSettingsRow {
  daily_limit_mode: 'auto' | 'custom';
  daily_limit_custom_usd: string | null;
  daily_limit_custom_khr: string | null;
  notify_daily_over: boolean;
  notify_category_over: boolean;
  monthly_threshold_pct: number;
  updated_at: Date;
}

export interface AlertSettings {
  dailyLimitMode: 'auto' | 'custom';
  /** The custom figure per currency, or null where there is none. */
  dailyLimitCustom: Record<Currency, string | null>;
  notifyDailyOver: boolean;
  notifyCategoryOver: boolean;
  monthlyThresholdPct: number;
  updatedAt: Date;
}

export async function getAlertSettings(tx: Tx): Promise<AlertSettings> {
  const [row] = await tx<AlertSettingsRow[]>`
    select daily_limit_mode, daily_limit_custom_usd, daily_limit_custom_khr,
           notify_daily_over, notify_category_over, monthly_threshold_pct, updated_at
      from alert_settings
  `;

  // Register creates this row in the same transaction as the account, so its
  // absence is a broken account rather than a case to paper over -- the same
  // line income_settings takes.
  if (!row) throw new Error('account has no alert_settings row');

  return toSettings(row);
}

/** One row of `alert_settings`, with the amounts formatted for their currency. */
function toSettings(row: AlertSettingsRow): AlertSettings {
  return {
    dailyLimitMode: row.daily_limit_mode,
    dailyLimitCustom: {
      USD:
        row.daily_limit_custom_usd === null
          ? null
          : formatAmount(row.daily_limit_custom_usd, 'USD'),
      KHR:
        row.daily_limit_custom_khr === null
          ? null
          : formatAmount(row.daily_limit_custom_khr, 'KHR'),
    },
    notifyDailyOver: row.notify_daily_over,
    notifyCategoryOver: row.notify_category_over,
    monthlyThresholdPct: row.monthly_threshold_pct,
    updatedAt: row.updated_at,
  };
}

export function toAlertSettingsResponse(settings: AlertSettings): AlertSettingsResponse {
  return {
    dailyLimitMode: settings.dailyLimitMode,
    dailyLimitCustom: CURRENCIES.flatMap((currency) => {
      const amount = settings.dailyLimitCustom[currency];
      return amount === null ? [] : [{ currency, amount }];
    }),
    notifyDailyOver: settings.notifyDailyOver,
    notifyCategoryOver: settings.notifyCategoryOver,
    monthlyThresholdPct: settings.monthlyThresholdPct,
    updatedAt: settings.updatedAt.toISOString(),
  };
}

/** What one currency's figures look like to the alert rules. */
export interface AlertInput {
  currency: Currency;
  /** Null when the user records no income in this currency at all. */
  income: string | null;
  spent: string;
  spentToday: string;
  /** The limit in force today, auto or custom; null when there is none. */
  dailyLimit: string | null;
  categories: {
    categoryId: string;
    name: string;
    amount: string;
    /** The budget, already checked to be in this currency. */
    budget: string | null;
  }[];
}

/**
 * The three rules, applied to one month's figures.
 *
 * Every comparison is **strictly greater than**, and every threshold is
 * inclusive of its own figure in the sense that spending *exactly* the limit is
 * not over it. Spending exactly $120 of a $120 budget has not passed it, and
 * telling someone they are over when they are level would make the alert
 * untrustworthy -- the once it matters, they would already have learned to
 * ignore it.
 *
 * `MONTHLY_THRESHOLD` is the exception, and deliberately: it fires at "reached",
 * because its whole purpose is a warning before the money is gone. At 80 per
 * cent of $1,200 it fires on the $960th dollar, not the $961st.
 *
 * Each rule can be switched off, except the monthly threshold -- its setting is
 * a percentage, and PLAN section 6 gives no way to turn it off. 100 per cent is
 * the way to be told only when the month's income is spent.
 */
export function evaluateAlerts(settings: AlertSettings, inputs: AlertInput[]): Alert[] {
  const alerts: Alert[] = [];

  for (const input of inputs) {
    if (settings.notifyDailyOver && input.dailyLimit !== null) {
      if (compareAmounts(input.spentToday, input.dailyLimit) > 0) {
        alerts.push({
          code: 'DAILY_OVER',
          currency: input.currency,
          limit: input.dailyLimit,
          actual: input.spentToday,
          categoryId: null,
          categoryName: null,
          thresholdPct: null,
        });
      }
    }

    if (settings.notifyCategoryOver) {
      for (const category of input.categories) {
        if (category.budget === null) continue;
        if (compareAmounts(category.amount, category.budget) <= 0) continue;

        alerts.push({
          code: 'CATEGORY_OVER',
          currency: input.currency,
          limit: category.budget,
          actual: category.amount,
          categoryId: category.categoryId,
          categoryName: category.name,
          thresholdPct: null,
        });
      }
    }

    // No income in this currency means no share of it to reach. Not zero: a
    // threshold of 80% of nothing would fire on the first riel spent, which is
    // the opposite of useful.
    if (input.income !== null) {
      const threshold = percentOfAmount(input.income, settings.monthlyThresholdPct, input.currency);

      if (compareAmounts(input.spent, threshold) >= 0) {
        alerts.push({
          code: 'MONTHLY_THRESHOLD',
          currency: input.currency,
          limit: threshold,
          actual: input.spent,
          categoryId: null,
          categoryName: null,
          thresholdPct: settings.monthlyThresholdPct,
        });
      }
    }
  }

  return alerts;
}

/**
 * The whole settings row, replaced.
 *
 * A currency absent from `dailyLimitCustom` is cleared rather than left alone:
 * this is a PUT, and the body is the setting. See `putAlertSettingsBodySchema`
 * for why that is the right verb for five fields with no way to say "clear".
 */
export async function putAlertSettings(
  sql: Sql,
  userId: string,
  input: PutAlertSettingsBody,
): Promise<AlertSettings> {
  const byCurrency = new Map(input.dailyLimitCustom.map((entry) => [entry.currency, entry]));

  const amountFor = (currency: Currency): string | null => {
    const entry = byCurrency.get(currency);
    return entry ? toNumeric(entry) : null;
  };

  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<AlertSettingsRow[]>`
      update alert_settings
         set daily_limit_mode = ${input.dailyLimitMode},
             daily_limit_custom_usd = ${amountFor('USD')},
             daily_limit_custom_khr = ${amountFor('KHR')},
             notify_daily_over = ${input.notifyDailyOver},
             notify_category_over = ${input.notifyCategoryOver},
             monthly_threshold_pct = ${input.monthlyThresholdPct},
             updated_at = now()
       returning daily_limit_mode, daily_limit_custom_usd, daily_limit_custom_khr,
                 notify_daily_over, notify_category_over, monthly_threshold_pct, updated_at
    `,
  );

  if (!row) throw new NotFoundError('alert settings');

  return toSettings(row);
}

/**
 * What the rules need, taken from the figures the dashboard shows.
 *
 * Only categories whose budget is in the block’s own currency are passed on:
 * `budget` is already `null` for the others, and a category with no budget in
 * this currency cannot be over one.
 */
export function toAlertInputs(figures: MonthFigures): AlertInput[] {
  return figures.currencies.map((block) => ({
    currency: block.currency,
    income: block.income,
    spent: block.spent,
    spentToday: block.spentToday,
    dailyLimit: block.dailyLimit,
    categories: block.byCategory
      .filter((entry) => entry.budget !== null)
      .map((entry) => ({
        categoryId: entry.categoryId,
        name: entry.name,
        amount: entry.amount,
        budget: entry.budget,
      })),
  }));
}

/**
 * `GET /alerts/current` (PLAN 9.1).
 *
 * The same rules, over the same figures, as the dashboard -- literally the same
 * functions, not a second implementation that agrees today. The difference is
 * only what is fetched: this needs the month’s totals and the settings, and
 * not the expense lists, so it is two queries rather than four.
 *
 * Read inside a REPEATABLE READ snapshot like the dashboard, so an expense
 * logged mid-request cannot put the totals and the budgets on either side of it
 * and produce an alert that matches neither.
 */
export async function getCurrentAlerts(
  sql: Sql,
  userId: string,
  timezone: string,
  requestedMonth: string | undefined,
): Promise<CurrentAlertsResponse> {
  const month = parseMonth(requestedMonth ?? currentMonthIn(timezone));

  // Unreachable: the query schema refuses anything unparseable and
  // `currentMonthIn` cannot produce a bad month. Thrown so a future caller that
  // skips the schema finds out loudly.
  if (!month) throw new NotFoundError('month');

  return withUserSnapshot(sql, userId, async (tx) => {
    const [summaries, settings] = await Promise.all([
      selectMonthSummary(tx, userId, month),
      getAlertSettings(tx),
    ]);

    const figures = buildMonthFigures(summaries, settings, timezone, month);

    return {
      month: figures.month,
      today: figures.today,
      isCurrentMonth: figures.isCurrentMonth,
      alerts: evaluateAlerts(settings, toAlertInputs(figures)),
    };
  });
}
