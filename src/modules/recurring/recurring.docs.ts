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
  createRecurringBodySchema,
  recurringIdParamsSchema,
  recurringQuerySchema,
  recurringResponseSchema,
  updateRecurringBodySchema,
} from './recurring.schema';

/** PLAN 6.2, the repeats half. */

const WHAT_IT_IS =
  'A repeat is a **rule**, not spending. It says “rent, $300, the 1st”, and a job ' +
  'running once a day turns it into an ordinary expense once a month. The expense it ' +
  'creates carries `recurringId`, so it can be told apart from one entered by hand; ' +
  'editing or deleting it afterwards works like any other expense.';

export function recurringPaths(registry: OpenAPIRegistry): void {
  const repeat = registry.register(
    'RecurringExpense',
    recurringResponseSchema.openapi('RecurringExpense'),
  );

  registry.registerPath({
    method: 'get',
    path: '/recurring-expenses',
    tags: ['Expenses'],
    summary: 'List monthly repeats',
    description: [
      WHAT_IT_IS,
      '',
      'Ordered by day of month, then name. Paused repeats are **included** by default,',
      'unlike archived categories: a paused repeat is still on the user’s list of',
      'repeats — that is the point of pausing rather than deleting — so hiding it would',
      'make it unreachable from the screen that manages it. `?active=true` or',
      '`?active=false` narrows it.',
      '',
      'Unpaginated. A person has a handful of repeats, not hundreds. `meta` is still',
      'there so the envelope matches every other list.',
      '',
      '`nextRunOn` is the date the next expense will be dated, or `null` while paused.',
      'It is worked out from the same condition the job uses, so the screen and the job',
      'cannot disagree.',
    ].join('\n'),
    request: { query: recurringQuerySchema },
    responses: {
      200: { description: 'The repeats.', content: json(listEnvelope(repeat)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/recurring-expenses',
    tags: ['Expenses'],
    summary: 'Add a monthly repeat',
    description: [
      WHAT_IT_IS,
      '',
      '`dayOfMonth` is **1–28**, so every repeat lands in every month. “The 31st, or',
      'the last day if there isn’t one” is a rule nobody asked for and two people would',
      'implement differently.',
      '',
      '**A new repeat never back-fills a day that has already arrived.** Created on the',
      '17th for the 1st — or for the 17th — the first expense it creates is *next*',
      'month’s, and `nextRunOn` says so. Otherwise setting up five repeats mid-month',
      'would produce five backdated entries the next morning, some already logged by',
      'hand. Log this month’s by hand if you want it; that is one action, and',
      'un-logging a surprise one is several.',
      '',
      'Same money rules as an expense: one currency, zero refused, KHR without decimals.',
      '`categoryId` must be one of the user’s own and not archived.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(createRecurringBodySchema.openapi('CreateRecurringRequest')) },
    },
    responses: {
      201: { description: 'The repeat as stored.', content: json(envelope(repeat)) },
      404: { description: 'No such category.', content: json(errorSchema) },
      409: { description: 'That category is archived.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/recurring-expenses/{id}',
    tags: ['Expenses'],
    summary: 'One repeat',
    description: 'Another user’s repeat is a 404, for the same reason as an expense.',
    request: { params: recurringIdParamsSchema },
    responses: {
      200: { description: 'The repeat.', content: json(envelope(repeat)) },
      404: { description: 'No such repeat.', content: json(errorSchema) },
      422: { description: 'That is not a valid id.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/recurring-expenses/{id}',
    tags: ['Expenses'],
    summary: 'Change or pause a repeat',
    description: [
      '`active: false` pauses it: the rule is kept, nothing is created, and `nextRunOn`',
      'becomes `null`. `active: true` resumes it.',
      '',
      '**An edit never touches `lastRunMonth`**, so it cannot make this month happen',
      'twice or be skipped. Moving the day from the 1st to the 20th after this month',
      'has already run means the 20th applies from next month — the only answer that',
      'neither duplicates nor loses a month.',
      '',
      '`currency` and `amount` must be sent together, as on an expense.',
      '',
      'Expenses already created are not changed. They are ordinary expenses now; edit',
      'them through `/expenses` if a past month needs correcting.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: recurringIdParamsSchema,
      body: { content: json(updateRecurringBodySchema.openapi('UpdateRecurringRequest')) },
    },
    responses: {
      200: { description: 'The repeat as it now stands.', content: json(envelope(repeat)) },
      404: { description: 'No such repeat, or no such category.', content: json(errorSchema) },
      409: { description: 'That category is archived.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/recurring-expenses/{id}',
    tags: ['Expenses'],
    summary: 'Remove a repeat',
    description:
      'The expenses it already created stay, with their `recurringId` set to `null` — ' +
      'the rule is gone, the spending happened. To stop a repeat while keeping the ' +
      'rule, PATCH `active: false` instead.',
    request: {
      headers: csrfRequestHeaders,
      params: recurringIdParamsSchema,
    },
    responses: {
      204: { description: 'It is gone.' },
      404: { description: 'No such repeat.', content: json(errorSchema) },
      422: { description: 'That is not a valid id.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });
}
