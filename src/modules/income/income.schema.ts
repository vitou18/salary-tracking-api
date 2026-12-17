import { z } from '../../lib/zod';
import { CURRENCIES, type Currency } from '../../config/constants';
import { describeMoneyProblem, parseAmount } from '../../lib/money';
import { YEAR_RANGE, parseMonth } from '../../lib/dates';

/**
 * Income (PLAN M4). One settings row holds the default for each currency; a
 * `monthly_incomes` row overrides one currency for one month.
 *
 * **The shape to understand first.** Income is a *list* of amounts, one per
 * currency, not a single figure. Someone paid in dollars has one entry; someone
 * paid in both has two; someone paid only in riel has one, and USD totals are
 * then absent from every report rather than shown as zero. An absent currency
 * and a zero are different answers, and a list is what keeps them apart without
 * a nullable field for each.
 */

/**
 * An amount, checked against the rules of its own currency: two decimals for
 * USD, none for KHR, because riel has no subunit in circulation.
 *
 * Zero is allowed here, unlike on an expense. "I earned nothing in dollars this
 * month" is a real thing to record, and it is not the same as leaving USD out.
 */
const moneySchema = z
  .object({
    currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
    amount: z.string().min(1).openapi({ example: '1200.00' }),
  })
  .strict()
  .transform((value, ctx) => {
    const parsed = parseAmount(value.amount, value.currency, { allowZero: true });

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

/** At most one entry per currency: two figures for USD would be ambiguous. */
function oneEntryPerCurrency<T extends { currency: Currency }>(
  entries: T[],
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<Currency>();

  for (const [index, entry] of entries.entries()) {
    if (seen.has(entry.currency)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index, 'currency'],
        message: `appears twice; give at most one ${entry.currency} amount`,
      });
    }
    seen.add(entry.currency);
  }
}

// ---------------------------------------------------------------------------
// /income-settings
// ---------------------------------------------------------------------------

/**
 * `fixed` or `monthly`.
 *
 * This is what the UI should show, not a change to how income is worked out.
 * PLAN section 6 states the formula without reference to it -- a month's
 * override wins if there is one, the default otherwise -- and that holds in
 * both modes. `fixed` means "I earn the same every month, show me one figure";
 * `monthly` means "show me the per-month screen". Switching to `fixed` does not
 * delete the overrides already recorded, and switching to `monthly` does not
 * discard the defaults, so neither switch loses anything.
 */
export const incomeModeSchema = z.enum(['fixed', 'monthly']).openapi({ example: 'fixed' });

const paydaySchema = z
  .number()
  .int()
  .min(1, 'must be between 1 and 28')
  // 28, so every month has one. A payday of 31 would not exist in February,
  // and "the 31st, or the last day if there isn't one" is a rule nobody asked
  // for (PLAN section 6).
  .max(28, 'must be between 1 and 28')
  .openapi({ example: 1 });

export const incomeSettingsResponseSchema = z.object({
  mode: incomeModeSchema,
  payday: paydaySchema,
  /** One entry per currency the user earns in. An absent currency means none. */
  defaults: z.array(
    z.object({
      currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
      amount: z.string().openapi({ example: '1200.00' }),
    }),
  ),
  updatedAt: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
});

export type IncomeSettingsResponse = z.infer<typeof incomeSettingsResponseSchema>;

/**
 * `PUT`, so the body is the whole setting. A currency left out of `defaults` is
 * cleared, which is how "I no longer earn in riel" is said. That is the point of
 * PUT over PATCH here: there are only three fields, and a partial update would
 * make "clear this" impossible to express without a null.
 */
export const putIncomeSettingsBodySchema = z
  .object({
    mode: incomeModeSchema,
    payday: paydaySchema,
    defaults: z.array(moneySchema).max(CURRENCIES.length).superRefine(oneEntryPerCurrency),
  })
  .strict();

export type PutIncomeSettingsBody = z.infer<typeof putIncomeSettingsBodySchema>;

// ---------------------------------------------------------------------------
// /monthly-incomes
// ---------------------------------------------------------------------------

/** `YYYY-MM` in the path. */
export const monthParamsSchema = z.object({
  month: z.string().refine((value) => parseMonth(value) !== null, {
    message: `must be a month like 2026-12, between ${YEAR_RANGE.min} and ${YEAR_RANGE.max}`,
  }),
});

export const monthlyIncomesQuerySchema = z.object({
  /** Defaults to the year the user is currently in, in their own timezone. */
  year: z.coerce
    .number()
    .int()
    .min(YEAR_RANGE.min)
    .max(YEAR_RANGE.max)
    .optional()
    .openapi({ example: 2026 }),
});

/**
 * The note is per amount, not per month, because that is how the column is:
 * `monthly_incomes` is one row per (month, currency). A single note per month
 * would have to be written to both rows and then one of them picked on the way
 * out, and that kind of lossy mapping is where bugs live.
 */
const monthlyAmountSchema = z.object({
  currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  amount: z.string().openapi({ example: '1500.00' }),
  note: z.string().nullable().openapi({ example: 'Includes the year-end bonus' }),
});

export const monthlyIncomeResponseSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  amounts: z.array(monthlyAmountSchema),
});

export type MonthlyIncomeResponse = z.infer<typeof monthlyIncomeResponseSchema>;

export const putMonthlyIncomeBodySchema = z
  .object({
    amounts: z
      .array(
        z
          .object({
            currency: z.enum(CURRENCIES),
            amount: z.string().min(1),
            note: z.string().trim().max(200, 'must be at most 200 characters').nullish(),
          })
          .strict()
          .transform((value, ctx) => {
            const parsed = parseAmount(value.amount, value.currency, { allowZero: true });

            if (!parsed.ok) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['amount'],
                message: describeMoneyProblem(parsed.problem, value.currency),
              });
              return z.NEVER;
            }

            return {
              currency: value.currency,
              amount: parsed.amount,
              note: value.note && value.note.length > 0 ? value.note : null,
            };
          }),
      )
      // An empty list would mean "this month has no overrides", which is what
      // DELETE says. Refusing it here keeps one meaning in one place.
      .min(1, 'give at least one amount, or DELETE the month to fall back to the default')
      .max(CURRENCIES.length)
      .superRefine(oneEntryPerCurrency),
  })
  .strict();

export type PutMonthlyIncomeBody = z.infer<typeof putMonthlyIncomeBodySchema>;

/**
 * What a month's income actually works out to, per currency, and where each
 * figure came from. `GET /income-settings/for/{month}` exists so the UI can
 * show "December: $1,500 (overridden)" without reimplementing the rule, and so
 * the dashboard and this screen can never disagree.
 */
export const resolvedIncomeResponseSchema = z.object({
  month: z.string().openapi({ example: '2026-12' }),
  amounts: z.array(
    z.object({
      currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
      amount: z.string().openapi({ example: '1500.00' }),
      /** `override` for a monthly_incomes row, `default` for the settings row. */
      source: z.enum(['override', 'default']).openapi({ example: 'override' }),
    }),
  ),
});

export type ResolvedIncomeResponse = z.infer<typeof resolvedIncomeResponseSchema>;
