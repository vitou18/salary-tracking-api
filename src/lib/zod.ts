import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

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
