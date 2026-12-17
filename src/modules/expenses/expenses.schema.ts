import { z } from '../../lib/zod';
import { CURRENCIES, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../config/constants';
import { describeMoneyProblem, parseAmount } from '../../lib/money';
import { YEAR_RANGE, parseMonth } from '../../lib/dates';

/**
 * Spending (PLAN M6).
 *
 * **The shape to understand first, and how it differs from income.** An
 * expense carries its amount *flat* -- `currency` and `amount` are fields on
 * the expense itself, not a nested object and not a list. Income nests and
 * lists because income genuinely is several amounts at once: someone paid in
 * both currencies has a dollar figure and a riel figure for the same month. An
 * expense is one purchase for one amount in one currency. A list would invite
 * "this coffee cost $2 and 8000 riel", which is either two expenses or a
 * conversion, and conversion is explicitly out of scope (PLAN section 2).
 *
 * So: one currency per expense, never added across currencies, and the month's
 * totals come back per currency instead.
 *
 * **Zero is refused**, unlike on income. "I earned nothing in dollars this
 * month" is a fact worth recording; "I spent nothing on this thing" is not an
 * expense at all. The database agrees -- `expenses_amount_positive` checks
 * `amount > 0` -- so this is the friendly 422 in front of a 23514.
 */

const name = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(120, 'must be at most 120 characters')
  .openapi({ example: 'Coffee and a croissant' });

const note = z.string().trim().max(500, 'must be at most 500 characters').nullish();

/** `cash`, `card`, `bank` or `other`, matching the `payment_method` enum. */
export const PAYMENT_METHODS = ['cash', 'card', 'bank', 'other'] as const;

const paymentMethod = z.enum(PAYMENT_METHODS).openapi({ example: 'cash' });

const categoryId = z.string().uuid('is not a valid category id').openapi({
  example: '26e5309e-4cb0-4439-9d43-51ff2215b530',
});

/**
 * The amount, checked against its own currency's rules: two decimals for USD,
 * none for KHR. `allowZero` is left at its default, so `"0"` and `"0.00"` are
 * both refused with "must be greater than zero".
 *
 * Flat rather than nested, so the two fields are validated together here. Both
 * are required: an amount with no currency cannot be stored, and defaulting to
 * the user's `defaultCurrency` on the server would make a UI bug look like a
 * deliberate choice months later in a report.
 */
function withCheckedAmount<T extends { currency: (typeof CURRENCIES)[number]; amount: string }>(
  value: T,
  ctx: z.RefinementCtx,
): (T & { amount: string }) | typeof z.NEVER {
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
}

/**
 * When it was spent, as an ISO 8601 instant. Optional: left out, the database
 * default `now()` stands, which is what "log this now" means.
 *
 * An **instant**, not a date, because which day an expense belongs to is worked
 * out in the user's timezone and that answer has to survive them travelling.
 * `spentAt` and `localDate` in the response are the two halves of that: the
 * instant is the fact, the local date is the fact read from where they are.
 */
const spentAt = z
  .string()
  .datetime({ offset: true, message: 'must be an ISO 8601 instant like 2026-12-17T10:30:00Z' })
  .openapi({ example: '2026-12-17T10:30:00.000Z' });

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const expenseResponseSchema = z.object({
  id: z.string().uuid().openapi({ example: 'b6f8e8f4-0b2e-4f3a-9a2a-2f9e1b6f0c11' }),
  name: z.string().openapi({ example: 'Coffee and a croissant' }),
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  amount: z.string().openapi({ example: '4.75' }),
  /** The instant it was spent. */
  spentAt: z.string().datetime().openapi({ example: '2026-12-17T10:30:00.000Z' }),
  /**
   * Which calendar day that instant falls on **where the user is**, as
   * `YYYY-MM-DD`. Computed by Postgres with `user_local_date(spent_at,
   * timezone)`, the same function the reports bucket by, so a day grouping in
   * the UI and a day grouping in a report can never disagree.
   */
  localDate: z.string().openapi({ example: '2026-12-17' }),
  /**
   * The clock time where the user is, as `HH:MM` on a 24-hour clock. The
   * same shift as `localDate`, not truncated to the day, so the two always
   * name one moment in one timezone. A client formatting `spentAt` itself
   * can ignore it; a CSV export cannot, which is why it is here and not
   * assembled in the exporter.
   */
  localTime: z.string().openapi({ example: '17:30' }),
  paymentMethod: z.enum(PAYMENT_METHODS).openapi({ example: 'cash' }),
  note: z.string().nullable().openapi({ example: null }),
  /** The category it is filed under, inlined so a list needs no second request. */
  category: z.object({
    id: z.string().uuid().openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
    name: z.string().openapi({ example: 'Food' }),
    color: z.string().openapi({ example: '#ef4444' }),
    /** True when the category has been archived; its old spending still shows. */
    archived: z.boolean().openapi({ example: false }),
  }),
  /**
   * The repeat that created this, or `null` when it was entered by hand. Set to
   * null rather than removed if the repeat is deleted: the spending happened.
   */
  recurringId: z.string().uuid().nullable().openapi({ example: null }),
  createdAt: z.string().datetime().openapi({ example: '2026-12-17T10:30:02.000Z' }),
  updatedAt: z.string().datetime().openapi({ example: '2026-12-17T10:30:02.000Z' }),
});

export type ExpenseResponse = z.infer<typeof expenseResponseSchema>;

// ---------------------------------------------------------------------------
// GET /expenses
// ---------------------------------------------------------------------------

/**
 * How a list may be ordered. A leading `-` is descending, which is the usual
 * convention and keeps the parameter to one value instead of a `sort` plus an
 * `order` that can contradict it.
 *
 * `-spentAt` is the default because the newest spending is what a person opens
 * the screen to see, and because `expenses_user_spent_at_idx` is
 * `(user_id, spent_at desc)` -- the default sort is the one the index already
 * answers without a sort step.
 */
export const EXPENSE_SORTS = [
  'spentAt',
  '-spentAt',
  'amount',
  '-amount',
  'name',
  '-name',
  'createdAt',
  '-createdAt',
] as const;

export type ExpenseSort = (typeof EXPENSE_SORTS)[number];

export const expensesQuerySchema = z
  .object({
    /**
     * `YYYY-MM`. The month is resolved in the user's timezone through
     * `user_month_range`, so 23:59 on the last day of the month is in it and
     * 00:01 the next morning is not -- whatever the server's clock thinks.
     */
    month: z
      .string()
      .refine((value) => parseMonth(value) !== null, {
        message: `must be a month like 2026-12, between ${YEAR_RANGE.min} and ${YEAR_RANGE.max}`,
      })
      .optional()
      .openapi({ example: '2026-12' }),

    categoryId: categoryId.optional(),

    /**
     * A filter, not a total: amounts in two currencies are never added, so a
     * list mixing both cannot carry a meaningful sum. PLAN section 7 does not
     * name this parameter; it is here because a UI showing "December: $635.25"
     * needs the dollars alone, and filtering client-side would make the
     * pagination lie.
     */
    currency: z.enum(CURRENCIES).optional().openapi({ example: 'USD' }),

    /**
     * Name search, case-insensitive and anywhere in the name. Backed by the
     * trigram index `expenses_name_trgm_idx`, so `%coffee%` does not mean a
     * sequential scan.
     */
    q: z.string().trim().min(1).max(120).optional().openapi({ example: 'coffee' }),

    page: z.coerce.number().int().min(1).default(1).openapi({ example: 1 }),

    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_PAGE_SIZE, `must be at most ${MAX_PAGE_SIZE}`)
      .default(DEFAULT_PAGE_SIZE)
      .openapi({ example: DEFAULT_PAGE_SIZE }),

    sort: z.enum(EXPENSE_SORTS).default('-spentAt').openapi({ example: '-spentAt' }),
  })
  .strict();

export type ExpensesQuery = z.infer<typeof expensesQuerySchema>;

// ---------------------------------------------------------------------------
// POST / PATCH / DELETE
// ---------------------------------------------------------------------------

export const createExpenseBodySchema = z
  .object({
    categoryId,
    name,
    currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
    amount: z.string().min(1).openapi({ example: '4.75' }),
    /** Left out, it is now. */
    spentAt: spentAt.optional(),
    /** Left out, it is `cash`, which is what most spending here is. */
    paymentMethod: paymentMethod.default('cash'),
    note: note,
  })
  .strict()
  .transform((value, ctx) => withCheckedAmount(value, ctx))
  .transform((value) => ({
    ...value,
    note: value.note && value.note.length > 0 ? value.note : null,
  }));

export type CreateExpenseBody = z.infer<typeof createExpenseBodySchema>;

/**
 * `PATCH`, not `PUT`: the edit screen changes one thing at a time -- a typo in
 * the name, the wrong category, an amount read off the receipt again.
 *
 * `currency` and `amount` must move together. Changing the currency alone would
 * reinterpret `"4.75"` as 4.75 riel, and changing an amount without saying
 * which currency it is in cannot be checked -- `"1000.50"` is fine in dollars
 * and meaningless in riel. The refinement below insists on both or neither.
 */
export const updateExpenseBodySchema = z
  .object({
    categoryId: categoryId.optional(),
    name: name.optional(),
    currency: z.enum(CURRENCIES).optional(),
    amount: z.string().min(1).optional(),
    spentAt: spentAt.optional(),
    paymentMethod: paymentMethod.optional(),
    /** `null` clears the note. */
    note: note,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Object.keys(value).length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'give at least one field to change',
      });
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
    // Re-run the parse to normalise ("12.5" -> "12.50"). `superRefine` above has
    // already reported anything unacceptable, so a failure here cannot happen;
    // the original is kept if it somehow does, rather than throwing twice.
    if (value.amount === undefined || value.currency === undefined) return value;

    const parsed = parseAmount(value.amount, value.currency);
    return parsed.ok ? { ...value, amount: parsed.amount } : value;
  });

export type UpdateExpenseBody = z.infer<typeof updateExpenseBodySchema>;

export const expenseIdParamsSchema = z.object({
  id: z.string().uuid('is not a valid expense id'),
});
