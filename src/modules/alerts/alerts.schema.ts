import { z } from '../../lib/zod';
import { CURRENCIES } from '../../config/constants';

/**
 * Alerts (PLAN section 6, and M9).
 *
 * **An alert carries no sentence.** It says what tripped, in which currency,
 * with the figures -- and the UI writes the words. That is not laziness: a
 * profile carries `language: en | km`, so any English the API invented would
 * have to be thrown away for half the users, and a Khmer translation of an
 * English string the server chose is worse than a Khmer string the UI chose.
 * The API owns the *rule*; the UI owns the *wording*.
 *
 * The evaluator that produces these lives in `alerts.service.ts` and is used by
 * the dashboard (M7) and, when M9 lands, by `GET /alerts/current`. One rule,
 * one implementation -- the same reason `getIncomeForMonth` is where it is.
 */

/**
 * - `DAILY_OVER` — today's spending passed the daily limit.
 * - `CATEGORY_OVER` — a category passed its monthly budget.
 * - `MONTHLY_THRESHOLD` — the month's spending reached the chosen share of the
 *   month's income (50, 80, 90 or 100 per cent).
 */
export const ALERT_CODES = ['DAILY_OVER', 'CATEGORY_OVER', 'MONTHLY_THRESHOLD'] as const;

export type AlertCode = (typeof ALERT_CODES)[number];

export const alertSchema = z.object({
  code: z.enum(ALERT_CODES).openapi({ example: 'CATEGORY_OVER' }),
  /** Which currency tripped. Alerts are never worked out across currencies. */
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  /**
   * The figure that was passed: the daily limit, the category's budget, or the
   * share of income the threshold names.
   */
  limit: z.string().openapi({ example: '120.00' }),
  /**
   * What was actually spent against it. Greater than `limit` for `DAILY_OVER`
   * and `CATEGORY_OVER`; greater than *or equal to* it for
   * `MONTHLY_THRESHOLD`, which fires at "reached" on purpose.
   */
  actual: z.string().openapi({ example: '133.95' }),
  /** Set on `CATEGORY_OVER` only. */
  categoryId: z
    .string()
    .uuid()
    .nullable()
    .openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
  categoryName: z.string().nullable().openapi({ example: 'Food' }),
  /** Set on `MONTHLY_THRESHOLD` only: 50, 80, 90 or 100. */
  thresholdPct: z.number().int().nullable().openapi({ example: 80 }),
});

export type Alert = z.infer<typeof alertSchema>;

export const alertSettingsResponseSchema = z.object({
  dailyLimitMode: z.enum(['auto', 'custom']).openapi({ example: 'auto' }),
  /**
   * Only read in `custom` mode. One entry per currency that has a figure; a
   * currency that is absent has no custom limit.
   */
  dailyLimitCustom: z.array(
    z.object({
      currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
      amount: z.string().openapi({ example: '40.00' }),
    }),
  ),
  notifyDailyOver: z.boolean().openapi({ example: true }),
  notifyCategoryOver: z.boolean().openapi({ example: true }),
  monthlyThresholdPct: z.number().int().openapi({ example: 80 }),
  updatedAt: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
});

export type AlertSettingsResponse = z.infer<typeof alertSettingsResponseSchema>;
