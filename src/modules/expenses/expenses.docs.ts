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
import {
  createExpenseBodySchema,
  expenseIdParamsSchema,
  expenseResponseSchema,
  expensesQuerySchema,
  updateExpenseBodySchema,
} from './expenses.schema';

/**
 * PLAN 6.2: "expenses and recurring guide with filter and sort examples".
 * The examples are here so they appear in Swagger UI next to the parameters
 * they describe, as well as in docs/api/expenses.md.
 */

const ONE_CURRENCY =
  'An expense carries **one** currency and one amount, as flat fields — not a list, ' +
  'the way income does. Income is several amounts at once (someone paid in both ' +
  'currencies has a dollar figure and a riel figure for the same month); a purchase ' +
  'is one amount. USD and KHR totals are reported separately and never converted.';

const LOCAL_DAY =
  '`spentAt` is an instant; `localDate` and `localTime` are the calendar day and the ' +
  'clock reading that instant falls on **where the user is**, from the `timezone` on ' +
  'their profile. That is why 23:59 and 00:01 two minutes apart land on different days, ' +
  'and why `?month=` is resolved in their timezone rather than the ' +
  "server's.";

export function expensePaths(registry: OpenAPIRegistry): void {
  const expense = registry.register('Expense', expenseResponseSchema.openapi('Expense'));

  registry.registerPath({
    method: 'get',
    path: '/expenses',
    tags: ['Expenses'],
    summary: 'List spending, with filters, search, sort and pagination',
    description: [
      LOCAL_DAY,
      '',
      '### Filters',
      '',
      'All of them combine, and all are optional. With none, the whole history comes',
      'back newest first.',
      '',
      '| Example | Means |',
      '| --- | --- |',
      '| `?month=2026-12` | December as the user’s own calendar has it |',
      '| `?categoryId=26e5309e-…` | One category, archived ones included |',
      '| `?currency=USD` | Dollars only — see below |',
      '| `?q=coffee` | Name contains “coffee”, case-insensitively |',
      '| `?month=2026-12&categoryId=…&q=taxi` | All three at once |',
      '',
      '`currency` is a filter, not a total. Amounts in two currencies are never added,',
      'so a mixed list cannot carry a meaningful sum — a screen showing',
      '“December: $635.25” asks for the dollars alone.',
      '',
      '`q` matches anywhere in the name and is backed by a trigram index, so it stays',
      'fast as the history grows. `%` and `_` are searched literally.',
      '',
      '### Sort',
      '',
      'One parameter; a leading `-` is descending.',
      '',
      '| Value | Order |',
      '| --- | --- |',
      '| `-spentAt` | Newest first — **the default** |',
      '| `spentAt` | Oldest first |',
      '| `-amount` | Largest first, within the currency filter |',
      '| `amount` | Smallest first |',
      '| `name` / `-name` | By name, case-insensitively |',
      '| `createdAt` / `-createdAt` | When it was entered, not when it was spent |',
      '',
      'Sorting by `amount` across both currencies orders 5000 KHR above $100, which is',
      'meaningless — pair it with `currency`.',
      '',
      'Every sort ends with the id as a tiebreaker, so paging through rows that share a',
      'timestamp never repeats or skips one.',
      '',
      '### Pagination',
      '',
      '`page` from 1, `pageSize` 1–100 (default 20). `meta.total` is the number of rows',
      'the filters match, not the number on this page.',
    ].join('\n'),
    request: { query: expensesQuerySchema },
    responses: {
      200: {
        description: 'The matching spending, with `meta.total`.',
        content: json(listEnvelope(expense)),
      },
      422: { description: 'A filter or sort value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/expenses',
    tags: ['Expenses'],
    summary: 'Log one expense',
    description: [
      ONE_CURRENCY,
      '',
      '**Zero and negative amounts are refused** — 422, not a rounding. Unlike income,',
      'where “I earned nothing in dollars this month” is a fact worth recording, an',
      'expense of nothing is not an expense. The database checks `amount > 0` as well.',
      '',
      'USD takes at most two decimals; KHR takes none, because riel has no subunit in',
      'circulation — `"1000.50"` in KHR is a 422.',
      '',
      '`spentAt` may be left out, and then it is now. Send an ISO 8601 instant with an',
      'offset to backdate one.',
      '',
      '`categoryId` must be one of the user’s own **and not archived**. An archived',
      'category still names old spending but takes no new spending: 409, with',
      '`details[0].field = "categoryId"`.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(createExpenseBodySchema.openapi('CreateExpenseRequest')) },
    },
    responses: {
      201: { description: 'The expense as stored.', content: json(envelope(expense)) },
      404: { description: 'No such category.', content: json(errorSchema) },
      409: { description: 'That category is archived.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/expenses/{id}',
    tags: ['Expenses'],
    summary: 'One expense',
    description:
      'Another user’s expense is a 404, not a 403 — row-level security has already ' +
      'removed it, so “not yours” and “not there” are the same answer and neither ' +
      'confirms the id exists.',
    request: { params: expenseIdParamsSchema },
    responses: {
      200: { description: 'The expense.', content: json(envelope(expense)) },
      404: { description: 'No such expense.', content: json(errorSchema) },
      422: { description: 'That is not a valid id.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/expenses/{id}',
    tags: ['Expenses'],
    summary: 'Change one expense',
    description: [
      'A field left out is unchanged; `note: null` clears the note.',
      '',
      '**`currency` and `amount` must be sent together.** Changing the currency alone',
      'would reinterpret `"4.75"` as 4.75 riel, and an amount with no currency cannot',
      'be checked — `"1000.50"` is fine in dollars and meaningless in riel. Sending one',
      'without the other is a 422.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: expenseIdParamsSchema,
      body: { content: json(updateExpenseBodySchema.openapi('UpdateExpenseRequest')) },
    },
    responses: {
      200: { description: 'The expense as it now stands.', content: json(envelope(expense)) },
      404: { description: 'No such expense, or no such category.', content: json(errorSchema) },
      409: { description: 'That category is archived.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/expenses/{id}',
    tags: ['Expenses'],
    summary: 'Remove one expense',
    description:
      'Deleted outright, not archived. A category is archived because old reports ' +
      'still have to name it; an expense **is** the history, so removing one says it ' +
      'never happened — a duplicate, or a mistake. Nothing points at it afterwards.',
    request: {
      headers: csrfRequestHeaders,
      params: expenseIdParamsSchema,
    },
    responses: {
      204: { description: 'It is gone.' },
      404: { description: 'No such expense.', content: json(errorSchema) },
      422: { description: 'That is not a valid id.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });
}
