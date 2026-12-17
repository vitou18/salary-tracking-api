import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import type { Currency } from '../config/constants';

/**
 * Adds `.openapi()` to every Zod schema.
 *
 * PLAN 11: write the Zod schema first, then generate the docs from it. Import
 * `z` from here -- never straight from `zod` -- in any file that describes a
 * request or a response, so the extension is always in place regardless of
 * module load order.
 */
extendZodWithOpenApi(z);

export { z };
export type { ZodTypeAny, ZodSchema } from 'zod';

/**
 * At most one entry per currency, for the request bodies that carry a list of
 * amounts -- income defaults, custom daily limits.
 *
 * Two USD figures in one list is not a value to pick between, it is a question
 * the request does not answer. Refusing it is the only reading that cannot be
 * wrong, and the issue is reported against the second entry so the UI can mark
 * the field the user is looking at.
 */
export function oneEntryPerCurrency<T extends { currency: Currency }>(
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
