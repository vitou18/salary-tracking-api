import { oneEntryPerCurrency, z } from '../../lib/zod';
import { CURRENCIES } from '../../config/constants';
import { describeMoneyProblem, parseAmount } from '../../lib/money';
import { YEAR_RANGE, parseMonth } from '../../lib/dates';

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
 * both the dashboard (M7) and `GET /alerts/current` (M9), over figures built by
 * one shared function. One rule, one implementation -- the same reason
 * `getIncomeForMonth` is where it is.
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

/**
 * The percentages PLAN section 6 names, and only those.
 *
 * A free integer would let someone ask to be warned at 3 %, which is a setting
 * that fires on the first coffee of the month and teaches them to ignore the
 * banner. The database agrees: `alert_settings_threshold_allowed` is a check
 * constraint on these four values, and a 422 here is a better answer than a
 * constraint violation surfacing as a 500.
 */
export const THRESHOLD_PCTS = [50, 80, 90, 100] as const;

const thresholdPctSchema = z
  .number()
  .int()
  .refine(
    (value): value is (typeof THRESHOLD_PCTS)[number] =>
      THRESHOLD_PCTS.includes(value as (typeof THRESHOLD_PCTS)[number]),
    {
      message: `must be one of ${THRESHOLD_PCTS.join(', ')}`,
    },
  )
  .openapi({ example: 80 });

/**
 * A custom daily limit. Zero is refused, unlike an income figure: a limit of
 * nothing would put every purchase over it, and "no limit in this currency" is
 * said by leaving the currency out.
 */
const customLimitSchema = z
  .object({
    currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
    amount: z.string().min(1).openapi({ example: '40.00' }),
  })
  .strict()
  .transform((value, ctx) => {
    const parsed = parseAmount(value.amount, value.currency);

    if (!parsed.ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount'],
        message: describeMoneyProblem(parsed.problem, value.currency),
      });
      return z.NEVER;
    }

    return { currency: value.currency, amount: parsed.amount };
  });

/**
 * `PUT`, so the body is the whole setting -- the same reasoning as
 * `/income-settings`. A currency left out of `dailyLimitCustom` has no custom
 * limit, which is how "stop capping my riel spending" is said without a null.
 */
export const putAlertSettingsBodySchema = z
  .object({
    dailyLimitMode: z.enum(['auto', 'custom']).openapi({ example: 'auto' }),
    dailyLimitCustom: z
      .array(customLimitSchema)
      .max(CURRENCIES.length)
      .superRefine(oneEntryPerCurrency),
    notifyDailyOver: z.boolean().openapi({ example: true }),
    notifyCategoryOver: z.boolean().openapi({ example: true }),
    monthlyThresholdPct: thresholdPctSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    // `custom` with no figures would silently behave as "no limit at all",
    // which is not what the user asked for and not what the screen would show.
    // The database refuses it too (alert_settings_custom_needs_amount).
    if (value.dailyLimitMode === 'custom' && value.dailyLimitCustom.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dailyLimitCustom'],
        message: 'give at least one amount in custom mode, or switch to auto',
      });
    }
  });

export type PutAlertSettingsBody = z.infer<typeof putAlertSettingsBodySchema>;

// ---------------------------------------------------------------------------
// /alerts/current
// ---------------------------------------------------------------------------

export const currentAlertsQuerySchema = z
  .object({
    /** Defaults to the month the user is in, from their profile timezone. */
    month: z
      .string()
      .refine((value) => parseMonth(value) !== null, {
        message: `must be a month like 2026-12, between ${YEAR_RANGE.min} and ${YEAR_RANGE.max}`,
      })
      .openapi({ example: '2026-12' })
      .optional(),
  })
  .strict();

export type CurrentAlertsQuery = z.infer<typeof currentAlertsQuerySchema>;

export const currentAlertsResponseSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  /** Today where the user is -- the day `DAILY_OVER` was judged against. */
  today: z.string().openapi({ example: '2026-12-17' }),
  /**
   * False for a month that is not the one the user is in. `DAILY_OVER` cannot
   * fire then: there is no "today" inside a month that is over, so the figure it
   * would compare is zero.
   */
  isCurrentMonth: z.boolean().openapi({ example: true }),
  /** Empty when nothing has tripped, which is the normal state. */
  alerts: z.array(alertSchema),
});

export type CurrentAlertsResponse = z.infer<typeof currentAlertsResponseSchema>;
