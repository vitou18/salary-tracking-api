import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  type RouteConfig,
} from '@asteasolutions/zod-to-openapi';
import { z } from '../lib/zod';
import { API_PREFIX } from '../config/constants';
import { healthPaths } from '../modules/health/health.docs';
import { authPaths } from '../modules/auth/auth.docs';
import { incomePaths } from '../modules/income/income.docs';
import { categoryPaths } from '../modules/categories/categories.docs';
import { expensePaths } from '../modules/expenses/expenses.docs';
import { recurringPaths } from '../modules/recurring/recurring.docs';
import { dashboardPaths } from '../modules/dashboard/dashboard.docs';
import { reportPaths } from '../modules/reports/reports.docs';
import { alertPaths } from '../modules/alerts/alerts.docs';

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
        'Anything else gets 403.',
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
