import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  authErrorResponses,
  commonErrorResponses,
  envelope,
  errorSchema,
  json,
  csrfRequestHeaders,
} from '../../docs/openapi';
import {
  alertSettingsResponseSchema,
  currentAlertsQuerySchema,
  currentAlertsResponseSchema,
  putAlertSettingsBodySchema,
} from './alerts.schema';

/** PLAN 9.2: "each rule with an example". They are, below and in the guide. */

const RULES = [
  '| `code` | Fires when | Switched by |',
  '| --- | --- | --- |',
  '| `DAILY_OVER` | `spentToday > dailyLimit` | `notifyDailyOver` |',
  '| `CATEGORY_OVER` | A category’s `amount > budget`, budget in the same currency | `notifyCategoryOver` |',
  '| `MONTHLY_THRESHOLD` | `spent >= monthlyThresholdPct% of income` | always on; set the percentage |',
  '',
  'The first two are **strictly** over. Spending exactly $120 of a $120 budget has',
  'not passed it, and an alert that fires when you are level is one people learn to',
  'ignore — then miss the once it mattered. `MONTHLY_THRESHOLD` is the deliberate',
  'exception: it fires at "reached", because its whole job is to warn *before* the',
  'money is gone. At 80 % of $1,200 it fires on the $960th dollar, not the $961st.',
  '',
  '**An alert carries no sentence.** It gives the code, the currency, the figures',
  'and the category — the UI writes the words. A profile carries',
  '`language: en | km`, so any English the API invented would be thrown away for',
  'half the users, and a Khmer translation of a string the server chose is worse',
  'than a Khmer string the UI chose. The API owns the rule; the UI owns the wording.',
].join('\n');

export function alertPaths(registry: OpenAPIRegistry): void {
  const settings = registry.register(
    'AlertSettings',
    alertSettingsResponseSchema.openapi('AlertSettings'),
  );
  const current = registry.register(
    'CurrentAlerts',
    currentAlertsResponseSchema.openapi('CurrentAlerts'),
  );

  registry.registerPath({
    method: 'get',
    path: '/alert-settings',
    tags: ['Alerts'],
    summary: 'Which alerts are on, and the daily-limit mode',
    description: [
      'Created with the account, so this never 404s for a signed-in user. The',
      'defaults are `auto`, both notifications on, and a threshold of 80 %.',
      '',
      '`dailyLimitCustom` lists only the currencies that have a figure. A currency',
      'absent from it has no custom limit, which in `custom` mode means no limit at',
      'all for that currency — not a limit of zero.',
    ].join('\n'),
    responses: {
      200: { description: 'The settings.', content: json(envelope(settings)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/alert-settings',
    tags: ['Alerts'],
    summary: 'Replace the alert settings',
    description: [
      'A `PUT`, so the body is the whole setting — the same reasoning as',
      '`/income-settings`. A currency left out of `dailyLimitCustom` is cleared,',
      'which is how "stop capping my riel spending" is said without needing a null.',
      '',
      '## `auto` against `custom`',
      '',
      'In `auto` mode the daily limit is `income / daysInMonth`, rounded down, and it',
      'moves when the income does. In `custom` mode it is exactly the figure given',
      'here, per currency, and the income is ignored for that purpose. **A custom',
      'limit replaces the automatic one; it does not cap it or add to it.** A custom',
      '$40 on a $1,200 month means $40, even though the automatic figure would have',
      'been $38.70.',
      '',
      '`custom` with an empty `dailyLimitCustom` is a 422. It would otherwise behave',
      'as "no limit at all", which is not what was asked for and not what the screen',
      'would show.',
      '',
      '## `monthlyThresholdPct`',
      '',
      'One of **50, 80, 90, 100** (PLAN section 6). A free integer would let someone',
      'ask to be warned at 3 %, which fires on the first coffee of the month and',
      'teaches them to ignore the banner. 100 is how to be told only once the',
      'month’s income is spent; there is no way to switch this rule off.',
      '',
      '## Switching a rule off hides it everywhere',
      '',
      '`notifyDailyOver: false` removes `DAILY_OVER` from `/alerts/current` **and**',
      'from the dashboard’s `alerts`, because both ask the same evaluator. It does',
      'not change `dailyLimit`, `spentToday` or `overBudget`: the figures are still',
      'reported, and the UI can still colour a bar. Only the alert goes away.',
      '',
      '## The rules',
      '',
      RULES,
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(putAlertSettingsBodySchema.openapi('PutAlertSettingsRequest')) },
    },
    responses: {
      200: { description: 'The settings as they now stand.', content: json(envelope(settings)) },
      422: {
        description: 'A bad percentage, a bad amount, or `custom` with no amounts.',
        content: json(errorSchema),
      },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/alerts/current',
    tags: ['Alerts'],
    summary: 'What is wrong right now',
    description: [
      'The same list the dashboard carries in its `alerts` field, from the same',
      'evaluator over the same figures — not a second implementation that agrees',
      'today. Use this when the screen does not need the rest of the dashboard: a',
      'banner, a badge, a poll.',
      '',
      '**Nothing is stored.** An alert is a fact about the figures as they are at the',
      'moment of asking, derived on the way out. There is no alerts table, nothing to',
      'mark as read, and no way for a stale row to claim an over-budget that was',
      'fixed an hour ago. Two consequences: fixing the overspend makes the alert',
      'disappear by itself, and the same alert is returned on every call until then.',
      '',
      'With no `month`, the month **the user** is in, from the `timezone` on their',
      'profile.',
      '',
      '`DAILY_OVER` can only fire for the current month: `spentToday` is `"0.00"` for',
      'any other, because there is no "today" inside a month that is over. The',
      'response carries `isCurrentMonth` so a client can tell the difference between',
      '"not over today" and "this question does not apply".',
      '',
      '## The rules',
      '',
      RULES,
    ].join('\n'),
    request: { query: currentAlertsQuerySchema },
    responses: {
      200: {
        description: 'What has tripped. `alerts` is empty when nothing has.',
        content: json(envelope(current)),
      },
      422: { description: 'That is not a month like 2026-12.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });
}
