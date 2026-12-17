import { z } from '../../lib/zod';
import { CURRENCIES } from '../../config/constants';
import { YEAR_RANGE, parseMonth } from '../../lib/dates';
import { expenseResponseSchema } from '../expenses/expenses.schema';
import { alertSchema } from '../alerts/alerts.schema';

/**
 * The dashboard (PLAN M7): one request that answers "where am I this month".
 *
 * **One request, on purpose.** Everything here could be assembled by the UI from
 * `/income/{month}`, `/categories`, `/expenses?month=` and `/alerts/current` --
 * four round trips, on a phone, over Cambodian mobile data, and four chances
 * for the pieces to disagree because an expense was logged between the second
 * and the third. This is one request, answered inside a single REPEATABLE READ
 * transaction, so every figure on screen is from the same instant.
 *
 * **Per currency, never combined.** The response carries a block per currency
 * rather than totals with a currency field, because a USD figure and a KHR
 * figure are two answers and never one. A currency appears when the user has
 * income in it **or** has spent in it -- so spending in a currency the user has
 * no income in is still shown, rather than silently dropped.
 */

export const dashboardQuerySchema = z
  .object({
    /**
     * `YYYY-MM`. Defaults to the month **the user** is in, from the timezone on
     * their profile -- which on the 1st can differ from the server's month by
     * seven hours.
     */
    month: z
      .string()
      .refine((value) => parseMonth(value) !== null, {
        message: `must be a month like 2026-12, between ${YEAR_RANGE.min} and ${YEAR_RANGE.max}`,
      })
      .optional()
      .openapi({ example: '2026-12' }),
  })
  .strict();

export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

const categoryTotalSchema = z.object({
  categoryId: z.string().uuid().openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
  name: z.string().openapi({ example: 'Food' }),
  color: z.string().openapi({ example: '#ef4444' }),
  /** Spent in this category, in this block's currency, this month. */
  amount: z.string().openapi({ example: '133.95' }),
  count: z.number().int().openapi({ example: 6 }),
  /**
   * The category's monthly budget, or `null` for none — **and also `null` when
   * the budget is in a different currency from this block.** A $120 food budget
   * says nothing about riel spending, so the KHR block shows no budget for Food
   * rather than comparing figures that cannot be compared.
   */
  budget: z.string().nullable().openapi({ example: '120.00' }),
  /** `amount > budget`. `false` when there is no budget to be over. */
  overBudget: z.boolean().openapi({ example: true }),
});

const currencyBlockSchema = z.object({
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),

  /**
   * The month's income in this currency: the `monthly-incomes` override if
   * there is one, the default otherwise. `null` when there is neither — not
   * zero. "No income in riel" and "earned nothing in riel" are different
   * answers, and only the second is a figure.
   */
  income: z.string().nullable().openapi({ example: '1200.00' }),

  spent: z.string().openapi({ example: '635.25' }),

  /** `income - spent`. `null` when there is no income. May be negative. */
  remaining: z.string().nullable().openapi({ example: '564.75' }),

  /** Spent **today**, where the user is. `"0.00"` before the first purchase. */
  spentToday: z.string().openapi({ example: '12.50' }),

  /**
   * Today's limit. In `auto` mode this is `income / daysInMonth`, rounded down;
   * in `custom` mode it is the figure the user set for this currency. `null`
   * when there is no income and no custom figure, so there is nothing to divide
   * and nothing was chosen.
   */
  dailyLimit: z.string().nullable().openapi({ example: '38.70' }),

  /**
   * `remaining / daysRemaining`, rounded down. What can still be spent each day
   * for the rest of the month without going over.
   *
   * `null` when there is no income, or when the month has no days left — a past
   * month has nothing to spread. Floored at zero rather than going negative:
   * having overspent, the honest answer is "nothing is safe", not a negative
   * daily allowance.
   */
  safePerDay: z.string().nullable().openapi({ example: '37.65' }),

  expenseCount: z.number().int().openapi({ example: 15 }),

  /** Largest first. Archived categories appear if they were spent in. */
  byCategory: z.array(categoryTotalSchema),
});

export const dashboardResponseSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  /** Today where the user is, so the UI need not work it out. */
  today: z.string().openapi({ example: '2026-12-17' }),
  /** True when `month` is the month the user is currently in. */
  isCurrentMonth: z.boolean().openapi({ example: true }),
  daysInMonth: z.number().int().openapi({ example: 31 }),
  /**
   * Days left in the month **including today**, which is the divisor of
   * `safePerDay`. `0` for a past month; every day of it for a future one.
   */
  daysRemaining: z.number().int().openapi({ example: 15 }),

  currencies: z.array(currencyBlockSchema),

  /** Everything logged today, where the user is. Newest first. Empty is normal. */
  todayItems: z.array(expenseResponseSchema),

  /** The ten most recent items **in this month**, newest first. */
  recent: z.array(expenseResponseSchema),

  /**
   * What is wrong right now, per currency. Carries figures, not sentences — the
   * UI writes the words, because a profile has a language and the API has no
   * business choosing Khmer phrasing. Empty when nothing has tripped.
   */
  alerts: z.array(alertSchema),
});

export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;
