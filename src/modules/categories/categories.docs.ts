import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  authErrorResponses,
  commonErrorResponses,
  envelope,
  errorSchema,
  json,
  listEnvelope,
  csrfRequestHeaders,
} from '../../docs/openapi';
import { CATEGORY_COLORS } from '../../config/constants';
import {
  categoriesQuerySchema,
  categoryIdParamsSchema,
  categoryResponseSchema,
  createCategoryBodySchema,
  reorderCategoriesBodySchema,
  deleteCategoryResponseSchema,
  updateCategoryBodySchema,
} from './categories.schema';

/** PLAN 5.2: the categories guide, "including delete behaviour". */

const DELETE_RULE =
  'A category that has never been used is **deleted**. A category with spending ' +
  'or a repeat behind it is **archived** instead, so old reports keep its name ' +
  'and colour. The response says which happened.';

const ARCHIVE_NAME_RULE =
  'Archiving does not free the name: the unique index covers archived rows too. ' +
  'A user with an archived "Food" cannot create a second one — they restore it ' +
  'with `PATCH { "archived": false }`.';

const ICON_RULE =
  'Icons are **not uploaded through this API**. The UI posts the file to the ' +
  'upload service at `https://uploads.vitou.site/files/uploads` with its own ' +
  'token, then sends the filename here as `icon`. A full URL under that prefix ' +
  'is accepted too and reduced to the filename; any other URL is a 422.\n\n' +
  'The response carries both: `icon` (the filename, which is what to send back ' +
  'on a later `PATCH`) and `iconUrl` (the absolute URL, composed from the ' +
  'service address so the UI never hardcodes it). **Reading that URL needs the ' +
  'upload service\u2019s token**, so a plain `<img src>` will not work — fetch it ' +
  'with the token and show the blob. This API holds no token for that service.\n\n' +
  '`svg` is not an accepted extension. An SVG is a document that can carry ' +
  'script and every account\u2019s icons share one host, so a crafted icon would ' +
  'run in that host\u2019s origin against every other file on it.';

export function categoryPaths(registry: OpenAPIRegistry): void {
  const category = registry.register('Category', categoryResponseSchema.openapi('Category'));
  const deleteResult = registry.register(
    'CategoryDeleteResult',
    deleteCategoryResponseSchema.openapi('CategoryDeleteResult'),
  );

  registry.registerPath({
    method: 'get',
    path: '/categories',
    tags: ['Categories'],
    summary: 'List categories',
    description: [
      'Ordered by `sortOrder`, then by name. Six are created with every account.',
      '',
      '**Archived categories are left out by default**, because the usual caller is',
      'the picker on the Add spending screen. Pass `includeArchived=true` for report',
      'filters, which still have to name spending in categories the user has since',
      'removed.',
      '',
      '`expenseCount` and `recurringCount` are on every row so the UI can tell,',
      'before offering Delete, whether it will archive. ' + DELETE_RULE,
    ].join('\n'),
    request: { query: categoriesQuerySchema },
    responses: {
      200: { description: 'The categories.', content: json(listEnvelope(category)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/categories',
    tags: ['Categories'],
    summary: 'Create a category',
    description: [
      `\`color\` must be one of the twelve in the palette: ${CATEGORY_COLORS.join(', ')}.`,
      'Upper case is accepted and folded down. Anything else is a 422 — the UI picks',
      'from a swatch, and accepting more than it offers would allow a category the',
      'colour picker cannot then edit.',
      '',
      '`budget` is optional and carries its own currency. A budget in USD says nothing',
      'about riel spending; the two are tracked and alerted on separately. `null` or',
      'omitted means no budget, so the category never raises an over-budget alert.',
      'An amount of `"0"` is a 422 — a budget of nothing is `null`.',
      '',
      '`sortOrder` defaults to the end of the list.',
      '',
      ICON_RULE,
      '',
      ARCHIVE_NAME_RULE,
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(createCategoryBodySchema.openapi('CreateCategoryRequest')) },
    },
    responses: {
      201: { description: 'The new category.', content: json(envelope(category)) },
      409: {
        description: 'A category of that name already exists, archived or not.',
        content: json(errorSchema),
      },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/categories/{id}',
    tags: ['Categories'],
    summary: 'One category',
    description:
      "One of this account's categories, archived or not. Another account's id gives " +
      'the same 404 as one that does not exist.',
    request: { params: categoryIdParamsSchema },
    responses: {
      200: { description: 'The category.', content: json(envelope(category)) },
      404: { description: 'No such category.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/categories/{id}',
    tags: ['Categories'],
    summary: 'Rename, recolour, budget or reorder a category',
    description: [
      'A field left out is unchanged. `budget: null` clears the budget.',
      '',
      '`archived` may only be `false`, which **restores** an archived category. There',
      'is no way to archive one here — that is what `DELETE` does, and having two',
      'ways to archive would mean two places to keep the "is it in use" rule.',
      '',
      'Renaming is allowed even for a category with spending: reports read the name',
      'through the category, so a rename applies everywhere at once. ' + ARCHIVE_NAME_RULE,
      '',
      '`icon: null` removes the icon and leaves the colour swatch. ' + ICON_RULE,
      '',
      'For a drag, use `PUT /categories/order` rather than a `sortOrder` per row.',
      '',
      'An empty body is a 422; give at least one field.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: categoryIdParamsSchema,
      body: { content: json(updateCategoryBodySchema.openapi('UpdateCategoryRequest')) },
    },
    responses: {
      200: { description: 'The category as it now stands.', content: json(envelope(category)) },
      404: { description: 'No such category.', content: json(errorSchema) },
      409: { description: 'Another category already has that name.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/categories/order',
    tags: ['Categories'],
    summary: 'Reorder the categories (drag and drop)',
    description: [
      'Send the whole list, top first. The ids given are numbered `sortOrder` 1..n',
      'and the list comes back in its new order.',
      '',
      '**One request for the whole arrangement, not one per moved row.** That is what',
      'a drag is. A `PATCH` per row would leave the list half-reordered if the third',
      'one failed, and two drags racing would interleave into an order nobody chose.',
      'Here it all lands in one transaction or none of it does, and sending the same',
      'body twice changes nothing the second time.',
      '',
      '**A category left out is placed after those listed**, keeping its position',
      'relative to the other omitted ones. So the UI can send just the unarchived',
      'list it is showing, and archived categories fall to the end.',
      '',
      'The response is the complete list, **archived included**, because the request',
      'renumbered rows the caller did not name. Replace the local state with it.',
      '',
      '```json',
      '{ "ids": ["26e5309e-…", "7a1b…", "c93f…"] }',
      '```',
      '',
      'An id that is not one of this account\u2019s categories is a **404** and nothing is',
      'reordered. A repeated id is a **422**: two positions for one category is not an',
      'order, and keeping the first silently would be a guess.',
      '',
      '`PATCH /categories/{id}` still takes a single `sortOrder`, which is fine for',
      '"move this one to the top" but not for a drag.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(reorderCategoriesBodySchema.openapi('ReorderCategoriesRequest')) },
    },
    responses: {
      200: {
        description: 'Every category, in its new order.',
        content: json(listEnvelope(category)),
      },
      404: {
        description: 'One of those ids is not a category of this account.',
        content: json(errorSchema),
      },
      422: {
        description: 'A repeated id, an empty list, or more than 200.',
        content: json(errorSchema),
      },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/categories/{id}',
    tags: ['Categories'],
    summary: 'Delete a category, or archive it if it has been used',
    description: [
      DELETE_RULE,
      '',
      'Answers **200**, not 204, with `outcome` in the body. A 204 could not tell the',
      'two apart, and the UI has to: "Food was archived; 6 items still use it" is a',
      'different message from "Food was deleted".',
      '',
      '```json',
      '{ "data": { "outcome": "archived", "category": { "archived": true, "…": "…" } } }',
      '{ "data": { "outcome": "deleted", "category": null } }',
      '```',
      '',
      'Deleting an already-archived category that is in use is harmless and reports',
      '`archived` again, keeping the original archive date.',
      '',
      'Nothing is lost either way: spending keeps pointing at the archived category,',
      'so every past report still shows the right name, colour and totals. To make a',
      'category usable again, restore it with `PATCH { "archived": false }`.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: categoryIdParamsSchema,
    },
    responses: {
      200: { description: 'What happened to it.', content: json(envelope(deleteResult)) },
      404: { description: 'No such category.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });
}
