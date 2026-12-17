import { z } from '../../lib/zod';
import { CURRENCIES } from '../../config/constants';
import { YEAR_RANGE, parseMonth } from '../../lib/dates';

/**
 * Reports (PLAN M8).
 *
 * Three endpoints, three different questions:
 *
 * - `/reports/monthly` — **how did this month go?** A day-by-day series to draw
 *   against the daily limit, and each category set beside what it was last
 *   month.
 * - `/reports/history` — **how do the months compare?** Income and spending per
 *   month, six months by default.
 * - `/reports/export` — **give me the rows.** CSV, for a spreadsheet or an
 *   accountant.
 *
 * Everything is per currency and nothing is ever added across currencies, the
 * same as everywhere else. The figures come from the same `monthly_summary()`
 * the dashboard reads, so a total here and a total there cannot disagree.
 */

const monthParam = z
  .string()
  .refine((value) => parseMonth(value) !== null, {
    message: `must be a month like 2026-12, between ${YEAR_RANGE.min} and ${YEAR_RANGE.max}`,
  })
  .openapi({ example: '2026-12' });

// ---------------------------------------------------------------------------
// /reports/monthly
// ---------------------------------------------------------------------------

export const monthlyReportQuerySchema = z
  .object({
    /** Defaults to the month the user is in, from their profile timezone. */
    month: monthParam.optional(),
  })
  .strict();

export type MonthlyReportQuery = z.infer<typeof monthlyReportQuerySchema>;

const daySchema = z.object({
  date: z.string().openapi({ example: '2026-12-17' }),
  amount: z.string().openapi({ example: '12.50' }),
  count: z.number().int().openapi({ example: 2 }),
  /**
   * `amount > dailyLimit` for that day. `false` when there is no limit. The
   * comparison is done here so the chart does not have to repeat it per point
   * and get the rounding slightly different.
   */
  overLimit: z.boolean().openapi({ example: false }),
});

/**
 * A category this month, beside the same category last month.
 *
 * A category appears when it was spent in **either** month. One that was used
 * last month and not this one comes back with `amount: "0.00"` and a negative
 * `change` — which is the whole point of a comparison, and would be missing if
 * the list were built from this month alone.
 */
const categoryComparisonSchema = z.object({
  categoryId: z.string().uuid().openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
  name: z.string().openapi({ example: 'Food' }),
  color: z.string().openapi({ example: '#ef4444' }),
  amount: z.string().openapi({ example: '133.95' }),
  count: z.number().int().openapi({ example: 6 }),
  previousAmount: z.string().openapi({ example: '120.00' }),
  /** `amount - previousAmount`. Negative when less was spent. */
  change: z.string().openapi({ example: '13.95' }),
  /**
   * The change as whole per cent, or `null` when last month was zero — "up from
   * nothing" has no percentage, and reporting one would mean dividing by zero
   * or inventing a figure.
   */
  changePct: z.number().int().nullable().openapi({ example: 12 }),
  /** `null` when there is no budget, or it is in another currency. */
  budget: z.string().nullable().openapi({ example: '120.00' }),
  overBudget: z.boolean().openapi({ example: true }),
});

const monthlyCurrencySchema = z.object({
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  income: z.string().nullable().openapi({ example: '1200.00' }),
  spent: z.string().openapi({ example: '635.25' }),
  previousSpent: z.string().openapi({ example: '580.00' }),
  /** `income / daysInMonth`, the line a daily chart is drawn against. */
  dailyLimit: z.string().nullable().openapi({ example: '38.70' }),
  expenseCount: z.number().int().openapi({ example: 15 }),
  /**
   * Every day of the month, in order, **including days with nothing spent** —
   * so a chart draws a continuous line without filling the gaps itself and
   * getting the month length wrong in February.
   */
  byDay: z.array(daySchema),
  /** Largest first, by this month's amount. */
  byCategory: z.array(categoryComparisonSchema),
});

export const monthlyReportResponseSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  previousMonth: z.string().openapi({ example: '2026-11' }),
  daysInMonth: z.number().int().openapi({ example: 31 }),
  currencies: z.array(monthlyCurrencySchema),
});

export type MonthlyReportResponse = z.infer<typeof monthlyReportResponseSchema>;

// ---------------------------------------------------------------------------
// /reports/history
// ---------------------------------------------------------------------------

/** PLAN section 7: "history 6 months by default". */
export const DEFAULT_HISTORY_MONTHS = 6;
export const MAX_HISTORY_MONTHS = 24;

export const historyQuerySchema = z
  .object({
    months: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_HISTORY_MONTHS, `must be at most ${MAX_HISTORY_MONTHS}`)
      .default(DEFAULT_HISTORY_MONTHS)
      .openapi({ example: DEFAULT_HISTORY_MONTHS }),
    /** The last month of the series. Defaults to the user's current month. */
    endingWith: monthParam.optional(),
  })
  .strict();

export type HistoryQuery = z.infer<typeof historyQuerySchema>;

const historyMonthSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  income: z.string().nullable().openapi({ example: '1200.00' }),
  spent: z.string().openapi({ example: '635.25' }),
  /** `income - spent`. `null` when there is no income that month. */
  remaining: z.string().nullable().openapi({ example: '564.75' }),
  expenseCount: z.number().int().openapi({ example: 15 }),
});

export const historyResponseSchema = z.object({
  /** The months in the series, oldest first — a chart's x axis. */
  months: z.array(z.string()).openapi({ example: ['2026-07', '2026-08'] }),
  currencies: z.array(
    z.object({
      currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
      /** One entry per month in `months`, in the same order, with no gaps. */
      months: z.array(historyMonthSchema),
    }),
  ),
});

export type HistoryResponse = z.infer<typeof historyResponseSchema>;

// ---------------------------------------------------------------------------
// /reports/export
// ---------------------------------------------------------------------------

/**
 * The export takes the same filters as `GET /expenses`, minus the paging.
 *
 * PLAN section 7 names only `month` and `format`. The rest are here because the
 * export is most useful as "give me the rows I am looking at" — a UI with a
 * search and a category filter on screen should be able to export exactly that,
 * and reusing one filter type means the CSV and the list can never disagree
 * about what matches.
 */
export const exportQuerySchema = z
  .object({
    month: monthParam.optional(),
    categoryId: z.string().uuid('is not a valid category id').optional(),
    currency: z.enum(CURRENCIES).optional(),
    q: z.string().trim().min(1).max(120).optional().openapi({ example: 'coffee' }),
    /** Only `csv`. An enum rather than ignored, so `format=xlsx` is a 422. */
    format: z.enum(['csv']).default('csv').openapi({ example: 'csv' }),
  })
  .strict();

export type ExportQuery = z.infer<typeof exportQuerySchema>;
