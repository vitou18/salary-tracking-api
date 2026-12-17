import type { Tx } from '../../lib/db';
import type { Currency } from '../../config/constants';
import { CURRENCIES } from '../../config/constants';
import { compareAmounts, formatAmount, percentOfAmount } from '../../lib/money';
import type { Alert, AlertSettingsResponse } from './alerts.schema';

/**
 * The alert rules (PLAN section 6 and 9.1), in one place.
 *
 * The dashboard (M7) shows these; `GET /alerts/current` (M9) will return the
 * same list. Neither recomputes them -- "am I over budget" having two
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
