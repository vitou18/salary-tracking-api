import { z } from '../../lib/zod';
import {
  CATEGORY_COLORS,
  CURRENCIES,
  ICON_EXTENSIONS,
  ICON_FILENAME_PATTERN,
  UPLOADS_BASE_URL,
} from '../../config/constants';
import { describeMoneyProblem, parseAmount } from '../../lib/money';

/**
 * Categories (PLAN M5). Six are created with every account; the user can add,
 * rename, recolour, budget and remove them.
 *
 * Two rules shape the schemas below, and both exist because a category is not
 * really deletable once it has been used:
 *
 * 1. **Names are unique per user, case-insensitively.** "Food" and "food" are
 *    one category, enforced by `categories_user_name_key` on
 *    `(user_id, lower(name))`.
 * 2. **Archiving does not free the name.** That index covers archived rows too,
 *    so a user with an archived "Food" cannot create a second one -- they
 *    restore it instead. See the guide; it is the one surprising thing here.
 */

const name = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(60, 'must be at most 60 characters')
  .openapi({ example: 'Groceries' });

/**
 * A colour from the fixed palette, not any hex string. See `CATEGORY_COLORS`
 * for why. Upper case is accepted and folded down, because `#EF4444` is the
 * same colour and the database check only allows lower case.
 */
const color = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(
    z.enum(CATEGORY_COLORS, {
      errorMap: () => ({ message: `must be one of: ${CATEGORY_COLORS.join(', ')}` }),
    }),
  )
  .openapi({ example: '#ef4444' });

/**
 * A monthly budget, or `null` for none. A budget carries its own currency and
 * is never compared across currencies: a $120 food budget says nothing about
 * riel spending, and the two are reported separately (PLAN section 6).
 *
 * Zero is refused. A budget of nothing is not a budget -- it is no budget, and
 * that is what `null` says. Allowing both would give the over-budget alert two
 * ways to mean the same thing.
 */
const budget = z
  .object({
    currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
    amount: z.string().min(1).openapi({ example: '120.00' }),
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
 * An uploaded icon, given as the **bare filename** the upload service returned.
 *
 * The file itself is not uploaded through this API. The UI sends it to
 * `https://uploads.vitou.site/files/uploads` with its own token and then puts
 * the filename here; see the guide for why it is not proxied.
 *
 * A full URL on that prefix is accepted and reduced to the filename, so the UI
 * can hand back whatever the upload service gave it without parsing it first.
 * **Any other URL is refused.** Storing an arbitrary one would put a value the
 * UI later drops into `<img src>` under the caller's control; `iconUrl` on the
 * way out is composed from the one trusted prefix instead.
 *
 * `null` clears the icon, and the UI falls back to the colour swatch.
 */
const icon = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(256, 'is too long')
  .transform((value, ctx) => {
    let filename = value;

    if (/^[a-z][a-z0-9+.-]*:/i.test(filename)) {
      const prefix = `${UPLOADS_BASE_URL}/`;

      if (!filename.startsWith(prefix)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `must be a filename, or a URL under ${UPLOADS_BASE_URL}/`,
        });
        return z.NEVER;
      }

      filename = filename.slice(prefix.length);
    }

    // A query string or fragment is not part of the name. Stripped before the
    // pattern check rather than after, so a cache-busted "food.png?v=2" is
    // accepted and stored as "food.png".
    filename = filename.split(/[?#]/)[0] ?? '';

    if (!ICON_FILENAME_PATTERN.test(filename) || filename.includes('..')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'must be a filename with no slashes and one of these extensions: ' +
          ICON_EXTENSIONS.join(', '),
      });
      return z.NEVER;
    }

    return filename;
  })
  .openapi({ type: 'string', example: 'a3f1c0-groceries.png' });

const sortOrder = z
  .number()
  .int()
  .min(0, 'must be zero or more')
  .max(32_767, 'is too large')
  .openapi({ example: 1 });

export const categoryResponseSchema = z.object({
  id: z.string().uuid().openapi({ example: '26e5309e-4cb0-4439-9d43-51ff2215b530' }),
  name: z.string().openapi({ example: 'Food' }),
  color: z.string().openapi({ example: '#ef4444' }),
  /**
   * The bare filename of the uploaded icon, or `null`. Send this back
   * unchanged on a `PATCH`; it is what the database stores.
   */
  icon: z.string().nullable().openapi({ example: 'a3f1c0-groceries.png' }),
  /**
   * The same icon as an absolute URL, composed from the upload service's
   * address so the UI never has to hardcode it. `null` when there is no icon.
   *
   * **Reading it needs the upload service's token**, so a plain `<img src>`
   * will not work: fetch it with the token and show the blob. That service is
   * not this API, and this API holds no token for it.
   */
  iconUrl: z
    .string()
    .url()
    .nullable()
    .openapi({ example: 'https://uploads.vitou.site/files/uploads/a3f1c0-groceries.png' }),
  /** `null` means no budget, so this category never raises an over-budget alert. */
  budget: z
    .object({
      currency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
      amount: z.string().openapi({ example: '120.00' }),
    })
    .nullable(),
  sortOrder: z.number().int().openapi({ example: 1 }),
  /** Archived categories are kept out of pickers but still name old spending. */
  archived: z.boolean().openapi({ example: false }),
  archivedAt: z.string().datetime().nullable().openapi({ example: null }),
  /**
   * How much spending points at this category, ever. The UI shows it as "used
   * by 6 items" so a person knows, before pressing Delete, that the category
   * will be archived rather than removed.
   */
  expenseCount: z.number().int().nonnegative().openapi({ example: 6 }),
  /** Whether a repeat still creates spending in it. Blocks nothing; informs. */
  recurringCount: z.number().int().nonnegative().openapi({ example: 1 }),
  createdAt: z.string().datetime().openapi({ example: '2026-12-01T08:00:00.000Z' }),
  updatedAt: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
});

export type CategoryResponse = z.infer<typeof categoryResponseSchema>;

export const categoriesQuerySchema = z.object({
  /**
   * Archived categories are left out by default, because the common caller is
   * a picker on the Add spending screen. Reports and filters ask for them.
   */
  includeArchived: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true')
    .openapi({ example: 'false' }),
});

export const createCategoryBodySchema = z
  .object({
    name,
    color,
    /** The filename from the upload service, or omitted for no icon. */
    icon: icon.nullish(),
    budget: budget.nullish(),
    /** Defaults to the end of the list, so a new category is not hidden at the top. */
    sortOrder: sortOrder.optional(),
  })
  .strict();

export type CreateCategoryBody = z.infer<typeof createCategoryBodySchema>;

/**
 * `PATCH`, not `PUT`: a category has five editable fields and the UI edits them
 * from different places -- the colour from a swatch, the budget from the budget
 * screen, the order from a drag. A field left out is unchanged; `budget: null`
 * clears the budget.
 */
export const updateCategoryBodySchema = z
  .object({
    name: name.optional(),
    color: color.optional(),
    /** `null` removes the icon and leaves just the colour swatch. */
    icon: icon.nullish(),
    budget: budget.nullish(),
    sortOrder: sortOrder.optional(),
    /**
     * `false` restores an archived category. There is no way to archive one
     * here: that is what `DELETE` does, and having two ways to archive would
     * mean two places to keep the "is it in use" rule.
     */
    archived: z.literal(false).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'give at least one field to change');

export type UpdateCategoryBody = z.infer<typeof updateCategoryBodySchema>;

/**
 * The new order, as the complete list of ids the user is looking at, top first.
 *
 * `PUT`, and one request for the whole list, because that is what a drag is: an
 * arrangement, not five independent edits. Sending a `PATCH` per moved row
 * would leave the list half-reordered if the third one failed, and two drags
 * racing would interleave into an order nobody chose. Here the whole
 * arrangement lands in one transaction or none of it does, and sending the same
 * body twice changes nothing the second time.
 *
 * Ids are numbered 1..n in the order given. **A category left out of the list
 * is placed after those listed**, keeping its position relative to the other
 * omitted ones -- so sending just the visible (unarchived) list does the
 * obvious thing and pushes archived categories to the end.
 *
 * An id that is not one of this account's categories is a 404, and nothing is
 * reordered. A duplicate is a 422: two positions for one category is not an
 * order, and silently keeping the first would be a guess.
 */
export const reorderCategoriesBodySchema = z
  .object({
    ids: z
      .array(z.string().uuid('is not a valid category id'))
      .min(1, 'give at least one category')
      .max(200, 'is too many categories')
      .refine((ids) => new Set(ids).size === ids.length, 'must not repeat a category'),
  })
  .strict();

export type ReorderCategoriesBody = z.infer<typeof reorderCategoriesBodySchema>;

export const categoryIdParamsSchema = z.object({
  id: z.string().uuid('is not a valid category id'),
});

/**
 * What `DELETE` did. A category that has never been used is removed outright; a
 * category with spending behind it is archived, so old reports keep its name
 * and colour (PLAN section 6).
 *
 * The outcome is in the body rather than implied by the status code, because
 * the UI has to say which happened -- "Food was archived; 6 items still use it"
 * is a different message from "Food was deleted", and a 204 cannot tell them
 * apart.
 */
export const deleteCategoryResponseSchema = z.object({
  outcome: z.enum(['deleted', 'archived']).openapi({ example: 'archived' }),
  /** The archived category, or `null` when it was deleted outright. */
  category: categoryResponseSchema.nullable(),
});

export type DeleteCategoryResponse = z.infer<typeof deleteCategoryResponseSchema>;
