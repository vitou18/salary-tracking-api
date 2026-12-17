import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  type RouteConfig,
} from '@asteasolutions/zod-to-openapi';
import { z } from '../lib/zod';
import { API_PREFIX, CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from '../config/constants';
import { healthPaths } from '../modules/health/health.docs';
import { authPaths } from '../modules/auth/auth.docs';
import { incomePaths } from '../modules/income/income.docs';
import { categoryPaths } from '../modules/categories/categories.docs';
import { expensePaths } from '../modules/expenses/expenses.docs';
import { recurringPaths } from '../modules/recurring/recurring.docs';
import { dashboardPaths } from '../modules/dashboard/dashboard.docs';
import { reportPaths } from '../modules/reports/reports.docs';
import { alertPaths } from '../modules/alerts/alerts.docs';
import { profilePaths } from '../modules/profile/profile.docs';

/**
 * PLAN section 8: `openapi.json` is generated from the same Zod schemas the
 * routes validate with, so the docs cannot drift from the code.
 *
 * Each module exports a `*.docs.ts` that registers its routes here. A route
 * that is not registered is not documented, and PLAN section 11 makes the
 * OpenAPI entry part of "a slice is done".
 */

export const API_VERSION = '1.0.0';

/** Wraps a payload schema in the success envelope from PLAN section 7. */
export function envelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({ data });
}

/** The same, for a list response, with pagination meta. */
export function listEnvelope<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item),
    meta: z.object({
      page: z.number().int().min(1).openapi({ example: 1 }),
      pageSize: z.number().int().min(1).max(100).openapi({ example: 20 }),
      total: z.number().int().min(0).openapi({ example: 46 }),
    }),
  });
}

export const errorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'VALIDATION_ERROR' }),
      message: z.string().openapi({ example: 'One or more values are not valid.' }),
      details: z
        .array(
          z.object({
            field: z.string().openapi({ example: 'amount' }),
            issue: z.string().openapi({ example: 'must be greater than 0' }),
          }),
        )
        .optional(),
    }),
  })
  .openapi('Error');

/** Error responses every endpoint can return, so each module stops repeating them. */
export const commonErrorResponses: RouteConfig['responses'] = {
  400: { description: 'The request body is not valid JSON.', content: json(errorSchema) },
  429: { description: 'Too many requests.', content: json(errorSchema) },
  500: { description: 'Something went wrong on our side.', content: json(errorSchema) },
};

/** Responses added to every endpoint that needs a session. */
export const authErrorResponses: RouteConfig['responses'] = {
  401: { description: 'Not signed in, or the session has expired.', content: json(errorSchema) },
  403: { description: 'The CSRF check failed.', content: json(errorSchema) },
};

/**
 * The CSRF header, as a declared parameter on every operation that changes data.
 *
 * It is here rather than in prose because prose is not something a client can
 * send. Without a declared parameter, Swagger UI renders no field for the header,
 * so every write tried from the docs site comes back 403 CSRF_FAILED -- the
 * requirement is stated in the API description and then impossible to meet from
 * the one page built for trying the API. Declaring it gives the docs site an input
 * with the value already filled in, and puts the requirement on each operation
 * where somebody meets it instead of only in the preamble.
 *
 * A single-value enum rather than a free string: the header has exactly one
 * acceptable value, which is also what makes Swagger UI preselect it.
 *
 * Spread into `request` on every post, put, patch and delete. `csrfGuard` lets
 * GET, HEAD and OPTIONS through, so those must NOT declare it -- a parameter the
 * server ignores is a lie the docs would be telling.
 */
export const csrfRequestHeaders = z.object({
  [CSRF_HEADER_NAME]: z.enum([CSRF_HEADER_VALUE]).openapi({
    param: {
      name: CSRF_HEADER_NAME,
      in: 'header',
      required: true,
      description:
        'Proves the request did not come from a form on another site. A custom header cannot be set cross-origin without a CORS preflight, and this API only preflights for its own origins.',
    },
    example: CSRF_HEADER_VALUE,
  }),
});

/** Shorthand for the `request` of an operation that only needs the CSRF header. */
export const csrfOnlyRequest = { headers: csrfRequestHeaders };

export function json(schema: z.ZodTypeAny): { 'application/json': { schema: z.ZodTypeAny } } {
  return { 'application/json': { schema } };
}

export function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();

  // The session cookie, for the docs' "Authorize" button.
  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: 'st_session',
    description:
      'Set by POST /auth/register and POST /auth/login as ' +
      'HttpOnly; Secure; SameSite=Strict. The browser sends it automatically; ' +
      'no token is ever returned in a response body.',
  });

  // Module docs. Add one line per module as it lands (PLAN section 9).
  healthPaths(registry);
  authPaths(registry);
  incomePaths(registry);
  categoryPaths(registry);
  expensePaths(registry);
  recurringPaths(registry);
  dashboardPaths(registry);
  reportPaths(registry);
  alertPaths(registry);
  profilePaths(registry);

  return registry;
}

export function buildOpenApiDocument(serverUrl: string) {
  const generator = new OpenApiGeneratorV31(buildRegistry().definitions);

  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Salary Tracking API',
      version: API_VERSION,
      description: [
        'REST API for the Salary Tracking app.',
        '',
        '## Authentication',
        '',
        'One `HttpOnly; Secure; SameSite=Strict` cookie named `st_session`, set by',
        'this API. There is no `Authorization` header and no token in any response',
        'body. On a 401 the UI sends the user to Log in.',
        '',
        'Every request that changes data must also carry',
        '`X-Requested-With: salary-tracking` and an `Origin` the API accepts.',
        'Anything else gets 403. Every such operation below declares the header, so',
        '"Try it out" fills it in for you.',
        '',
        '> **Trying a write from this page.** This site is published separately from the',
        '> API, so the browser sends this site as the `Origin`. The API only answers a CORS',
        '> preflight for the origins in `APP_ORIGIN`, and the CSRF check refuses any other',
        "> one, so a write from here needs this site's origin added to `APP_ORIGIN` for",
        '> the environment you are pointing at. Reads need no preflight and work either',
        '> way. The `.http` files in the docs pack carry the header and send no `Origin`',
        '> at all, which is why they work from anywhere.',
        '',
        '## Money',
        '',
        'Amounts are **strings** (`"12.50"`), never numbers, so nothing is lost to',
        'floating point. Every amount carries its own currency, `USD` or `KHR`.',
        'Totals, limits and alerts are worked out per currency and are never added',
        'across currencies. KHR is shown without decimals.',
        '',
        '## Dates',
        '',
        'Timestamps are ISO 8601. Months are `YYYY-MM`. "Today" and "this month"',
        "are worked out in the user's own timezone, not the server's.",
      ].join('\n'),
      license: { name: 'Proprietary' },
    },
    servers: [{ url: serverUrl, description: 'API base URL' }],
    // The session cookie is the default for every path. The handful that are
    // public -- health, register, login, the password-reset pair -- override it
    // with `security: []`, so a new endpoint is private unless it says so.
    security: [{ sessionCookie: [] }],
    tags: [
      { name: 'Health', description: 'Service and database status' },
      { name: 'Auth', description: 'Register, sign in, sessions and password reset' },
      { name: 'Profile', description: 'Name, currency, language, timezone, dark mode' },
      { name: 'Income', description: 'Default monthly income and per-month overrides' },
      { name: 'Categories', description: 'Spending categories and their budgets' },
      { name: 'Expenses', description: 'Spending items and monthly repeats' },
      { name: 'Dashboard', description: 'Totals, safe spend per day and active alerts' },
      { name: 'Reports', description: 'Monthly report data, history and CSV export' },
      { name: 'Alerts', description: 'Alert settings and what to show now' },
    ],
  });
}

export { API_PREFIX };
