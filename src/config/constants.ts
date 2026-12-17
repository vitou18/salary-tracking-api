/**
 * Values shared by the Worker and by Node-side tooling (the OpenAPI build, the
 * seed script, tests).
 *
 * Nothing here may import a Worker-only module: `src/docs/build-openapi.ts`
 * runs in plain Node, where `cloudflare:workers` does not resolve.
 */

/** Everything in PLAN section 7 lives under this prefix. */
export const API_PREFIX = '/api/v1';

/** The one session cookie. PLAN section 4. */
export const SESSION_COOKIE_NAME = 'st_session';

/** Sliding session lifetime: 30 days, extended on use. */
export const SESSION_TTL_DAYS = 30;

/** One-time password-reset token lifetime. */
export const PASSWORD_RESET_TTL_MINUTES = 30;

/** Required on every request that changes data, alongside a matching Origin. */
export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'salary-tracking';

/** PLAN section 7: `pageSize` is capped. */
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/** The two currencies, never converted into one another. */
export const CURRENCIES = ['USD', 'KHR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Profile languages. */
export const LANGUAGES = ['en', 'km'] as const;
export type Language = (typeof LANGUAGES)[number];

export const DEFAULT_TIMEZONE = 'Asia/Phnom_Penh';
