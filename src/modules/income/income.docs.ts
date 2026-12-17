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
  incomeSettingsResponseSchema,
  monthParamsSchema,
  monthlyIncomeResponseSchema,
  monthlyIncomesQuerySchema,
  putIncomeSettingsBodySchema,
  putMonthlyIncomeBodySchema,
  resolvedIncomeResponseSchema,
} from './income.schema';

/**
 * PLAN 4.2: the income guide's one idea is "month override, else default", so
 * it is stated on every path that touches it rather than in one place a reader
 * might not reach.
 */

const FORMULA =
  "A month's income, per currency, is the `monthly-incomes` entry for that month " +
  'and currency if there is one, and the matching `defaults` entry otherwise. ' +
  'That holds in both `fixed` and `monthly` mode.';

const SIDE_BY_SIDE =
  'USD and KHR are separate figures and are never added together or converted. ' +
  'A currency with no entry means no income in it at all, which is not the same ' +
  'as zero: reports leave that currency out rather than showing totals of 0.';

export function incomePaths(registry: OpenAPIRegistry): void {
  const settings = registry.register(
    'IncomeSettings',
    incomeSettingsResponseSchema.openapi('IncomeSettings'),
  );
  const monthly = registry.register(
    'MonthlyIncome',
    monthlyIncomeResponseSchema.openapi('MonthlyIncome'),
  );
  const resolved = registry.register(
    'ResolvedIncome',
    resolvedIncomeResponseSchema.openapi('ResolvedIncome'),
  );

  registry.registerPath({
    method: 'get',
    path: '/income-settings',
    tags: ['Income'],
    summary: 'Default income per currency, mode and payday',
    description: [
      'One row per account, created at register, so this never 404s for a working',
      'account.',
      '',
      SIDE_BY_SIDE,
      '',
      '`mode` is a hint about which screen to show, not a change to the formula.',
      '`fixed` means "the same every month"; `monthly` means "I set it per month".',
      'Switching modes does not delete anything either way.',
    ].join('\n'),
    responses: {
      200: { description: 'The income settings.', content: json(envelope(settings)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/income-settings',
    tags: ['Income'],
    summary: 'Replace the income settings',
    description: [
      'The body replaces the whole setting. **A currency left out of `defaults` is',
      'cleared**, which is how "I no longer earn in riel" is said. There is no PATCH:',
      'with three fields, a partial update would make "clear this" impossible to',
      'express without a null.',
      '',
      'Amounts are strings. USD takes at most two decimals; KHR takes none, because',
      'riel has no subunit in circulation — `"1000.50"` in KHR is a 422, not a',
      'rounding.',
      '',
      '`payday` is 1–28, so every month has one.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(putIncomeSettingsBodySchema.openapi('PutIncomeSettingsRequest')) },
    },
    responses: {
      200: { description: 'The settings as they now stand.', content: json(envelope(settings)) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/monthly-incomes',
    tags: ['Income'],
    summary: 'Per-month overrides for one year',
    description: [
      'Only months that have an override appear. A month that is absent takes the',
      'default, so an empty list means "every month this year uses the default".',
      '',
      'With no `year`, the year **the user** is in, worked out from the timezone on',
      'their profile rather than from the server clock — on 1 January the two can',
      'differ.',
      '',
      FORMULA,
    ].join('\n'),
    request: { query: monthlyIncomesQuerySchema },
    responses: {
      200: { description: 'Overrides, oldest month first.', content: json(listEnvelope(monthly)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/monthly-incomes/{month}',
    tags: ['Income'],
    summary: 'One month’s override',
    description:
      'The override for one month, as `YYYY-MM`. **404 when the month has no ' +
      'override** — that is the normal case, not an error, and it means the month ' +
      'takes the default. Use `GET /income/{month}` for the resolved figure.',
    request: { params: monthParamsSchema },
    responses: {
      200: { description: 'The override.', content: json(envelope(monthly)) },
      404: { description: 'That month has no override.', content: json(errorSchema) },
      422: { description: 'That is not a month like 2026-12.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/monthly-incomes/{month}',
    tags: ['Income'],
    summary: 'Set one month’s income',
    description: [
      "The body replaces that month's overrides outright. **A currency left out",
      'loses its override** and falls back to the default — the same thing `DELETE`',
      'does for every currency at once.',
      '',
      'At least one amount is required. An empty list is a 422 rather than a silent',
      'delete, so there is one way to say "use the default" and it is `DELETE`.',
      '',
      'The `note` belongs to the amount, not the month, because the stored row is one',
      'per (month, currency). Two currencies can carry different notes.',
      '',
      'Answers 200, not 201: the month is the resource and it always existed.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: monthParamsSchema,
      body: { content: json(putMonthlyIncomeBodySchema.openapi('PutMonthlyIncomeRequest')) },
    },
    responses: {
      200: { description: 'The month as it now stands.', content: json(envelope(monthly)) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/monthly-incomes/{month}',
    tags: ['Income'],
    summary: 'Clear one month’s override',
    description:
      'Removes every override for that month, so it falls back to the defaults. ' +
      '404 when there was nothing to remove — the UI is deleting something it has ' +
      'just listed, so nothing there means the two disagree and a refresh is due.',
    request: {
      headers: csrfRequestHeaders,
      params: monthParamsSchema,
    },
    responses: {
      204: { description: 'The month now uses the default.' },
      404: { description: 'That month had no override.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/income/{month}',
    tags: ['Income'],
    summary: 'What a month’s income works out to',
    description: [
      FORMULA,
      '',
      'This endpoint applies that rule so the UI does not have to. Each amount says',
      'where it came from — `override` or `default` — so a screen can show',
      '"$1,500 (set for December)" without fetching both resources and combining',
      'them itself.',
      '',
      'The dashboard (M7) and the reports (M8) call the same service function, so',
      'this and they can never disagree.',
      '',
      SIDE_BY_SIDE,
    ].join('\n'),
    request: { params: monthParamsSchema },
    responses: {
      200: {
        description: 'The resolved income, per currency.',
        content: json(envelope(resolved)),
      },
      422: { description: 'That is not a month like 2026-12.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });
}
