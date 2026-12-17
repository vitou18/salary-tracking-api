import { z } from '../../lib/zod';
import { CURRENCIES } from '../../config/constants';
import { describeMoneyProblem, parseAmount } from '../../lib/money';
import { PAYMENT_METHODS } from '../expenses/expenses.schema';

/**
 * Monthly repeats (PLAN 6.1: "Recurring expenses CRUD" and "Cron Trigger job
 * that creates repeats each month").
 *
 * A repeat is a *rule*, not spending. It says "rent, $300, the 1st" and the
 * daily job turns it into an ordinary expense once a month. Everything about an
 * expense applies here -- flat amount, one currency, zero refused -- plus two
 * fields of its own:
 *
 * - **`dayOfMonth` is capped at 28**, enforced by `recurring_expenses_day_range`
 *   as well, so every repeat lands in every month. "The 31st, or the last day
 *   if there isn't one" is a rule nobody asked for and two people would
 *   implement differently (PLAN section 6 takes the same line for `payday`).
 * - **`active`** pauses a repeat without losing it, which is what a user wants
 *   when a subscription is suspended for two months.
 */

const name = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(120, 'must be at most 120 characters')
  .openapi({ example: 'Rent' });

const categoryId = z.string().uuid('is not a valid category id').openapi({
  example: '26e5309e-4cb0-4439-9d43-51ff2215b530',
});

const dayOfMonth = z
  .number()
  .int()
  .min(1, 'must be between 1 and 28')
  .max(28, 'must be between 1 and 28')
  .openapi({ example: 1 });

const paymentMethod = z.enum(PAYMENT_METHODS).openapi({ example: 'bank' });

export const recurringResponseSchema = z.object({
  id: z.string().uuid().openapi({ example: '0c9d2f5e-7b1a-4d8c-9f3b-1a2b3c4d5e6f' }),
  name: z.string().openapi({ example: 'Rent' }),
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  amount: z.string().openapi({ example: '300.00' }),
  dayOfMonth: z.number().int().openapi({ example: 1 }),
  paymentMethod: z.enum(PAYMENT_METHODS).openapi({ example: 'bank' }),
  /** `false` pauses it. The rule is kept; nothing is created while it is off. */
  active: z.boolean().openapi({ example: true }),
  /**
   * The month this last created an expense for, as `YYYY-MM`, or `null` if it
   * never has. This is the field that makes the job safe to run twice: it is
   * claimed by an UPDATE before the expense is inserted.
   */
  lastRunMonth: z.string().nullable().openapi({ example: '2026-11' }),
  /**
   * The date the next expense will be dated, as `YYYY-MM-DD`, or `null` when
   * the repeat is paused. Worked out from the same condition the job uses, so
   * the screen and the job agree.
   *
   * A repeat whose day has already passed this month shows next month's date —
   * a new repeat never back-fills a day that has already arrived. See
   * `createRecurring`.
   */
  nextRunOn: z.string().nullable().openapi({ example: '2027-01-01' }),
  category: z.object({
    id: z.string().uuid().openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
    name: z.string().openapi({ example: 'Housing' }),
    color: z.string().openapi({ example: '#3b82f6' }),
    archived: z.boolean().openapi({ example: false }),
  }),
  createdAt: z.string().datetime().openapi({ example: '2026-11-02T04:00:00.000Z' }),
  updatedAt: z.string().datetime().openapi({ example: '2026-11-02T04:00:00.000Z' }),
});

export type RecurringResponse = z.infer<typeof recurringResponseSchema>;

export const recurringQuerySchema = z
  .object({
    /**
     * Paused repeats are included by default, unlike archived categories. A
     * paused repeat is still on the user's list of repeats — that is the whole
     * point of pausing rather than deleting — so hiding it would make it
     * unreachable from the screen that manages it.
     */
    active: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === 'true'))
      .openapi({ example: 'true' }),
  })
  .strict();

export type RecurringQuery = z.infer<typeof recurringQuerySchema>;

export const createRecurringBodySchema = z
  .object({
    categoryId,
    name,
    currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
    amount: z.string().min(1).openapi({ example: '300.00' }),
    dayOfMonth,
    paymentMethod: paymentMethod.default('cash'),
    active: z.boolean().default(true),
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

    return { ...value, amount: parsed.amount };
  });

export type CreateRecurringBody = z.infer<typeof createRecurringBodySchema>;

/** Same pairing rule as an expense: `currency` and `amount` move together. */
export const updateRecurringBodySchema = z
  .object({
    categoryId: categoryId.optional(),
    name: name.optional(),
    currency: z.enum(CURRENCIES).optional(),
    amount: z.string().min(1).optional(),
    dayOfMonth: dayOfMonth.optional(),
    paymentMethod: paymentMethod.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Object.keys(value).length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'give at least one field to change' });
      return;
    }

    if ((value.amount === undefined) !== (value.currency === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [value.amount === undefined ? 'amount' : 'currency'],
        message: 'send amount and currency together, so the amount can be checked against it',
      });
      return;
    }

    if (value.amount !== undefined && value.currency !== undefined) {
      const parsed = parseAmount(value.amount, value.currency);
      if (!parsed.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amount'],
          message: describeMoneyProblem(parsed.problem, value.currency),
        });
      }
    }
  })
  .transform((value) => {
    if (value.amount === undefined || value.currency === undefined) return value;
    const parsed = parseAmount(value.amount, value.currency);
    return parsed.ok ? { ...value, amount: parsed.amount } : value;
  });

export type UpdateRecurringBody = z.infer<typeof updateRecurringBodySchema>;

export const recurringIdParamsSchema = z.object({
  id: z.string().uuid('is not a valid repeat id'),
});
