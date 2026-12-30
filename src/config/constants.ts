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

/**
 * The colours a category may be (PLAN 5.1: "colour from allowed list").
 *
 * A fixed palette rather than any `#rrggbb`, for two reasons. Charts and
 * budget bars have to stay legible side by side, and a user who picks their own
 * can produce two categories nobody can tell apart, or one invisible on the
 * dark theme. And the UI picks from a palette anyway (PLAN section 6), so
 * accepting more than it offers would only let a hand-written request create a
 * category the colour picker cannot then edit.
 *
 * Lower case, because `categories_color_format` checks `^#[0-9a-f]{6}$`.
 * The first six are what every new account starts with; see
 * `DEFAULT_CATEGORIES` in drizzle/schema/categories.ts.
 */
export const CATEGORY_COLORS = [
  '#ef4444', // red -- Food
  '#f59e0b', // amber -- Transport
  '#3b82f6', // blue -- Housing
  '#10b981', // emerald -- Utilities
  '#8b5cf6', // violet -- Health
  '#64748b', // slate -- Other
  '#ec4899', // pink
  '#f97316', // orange
  '#84cc16', // lime
  '#14b8a6', // teal
  '#06b6d4', // cyan
  '#6366f1', // indigo
] as const;

export type CategoryColor = (typeof CATEGORY_COLORS)[number];

/**
 * Where category icons live.
 *
 * Icons are uploaded to a separate file service, not to this API. A category
 * row stores only the **bare filename**; the absolute URL is composed here and
 * returned as `iconUrl`, so moving the service is one edit rather than an
 * `update` over every user's rows. It also keeps a user-supplied URL out of the
 * database: the only thing accepted is a filename, so there is no `javascript:`
 * or internal address to echo back at the UI later.
 *
 * No trailing slash. Also used by `categories.schema.ts`, which accepts a full
 * URL on this prefix and reduces it to the filename, so the UI can send back
 * whatever the upload service gave it.
 */
export const UPLOADS_BASE_URL = 'https://uploads.vitou.site/files/uploads';

/**
 * Image extensions a category icon may have.
 *
 * `svg` is deliberately absent. An SVG is a document that can carry script, and
 * these are served from one shared host, so a crafted icon would run in that
 * host's origin against every other file on it. The UI's own icon set covers
 * the vector case; uploads are photos and PNGs.
 */
export const ICON_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif'] as const;

/** A bare filename: no slash, no backslash, no `..`, and a known extension. */
export const ICON_FILENAME_PATTERN = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\\.(${ICON_EXTENSIONS.join('|')})$`,
  'i',
);

/** Composes the public URL of an icon. */
export function iconUrl(filename: string): string {
  return `${UPLOADS_BASE_URL}/${filename}`;
}
