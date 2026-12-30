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

/*
 * Category icons.
 *
 * Icons are uploaded to a separate file service, not to this API, and this API
 * deliberately knows **no address for it**. A category row stores the bare
 * filename and the response hands that same string back; composing a URL is
 * the client's job, because the client is the side that knows where the files
 * live.
 *
 * This API briefly returned an `iconUrl` alongside it. That was dropped: the
 * URL it composed pointed at a path that turned out to serve JSON metadata
 * rather than image bytes, and the folder behind it then moved. A URL built
 * from a constant here is a second place to keep correct, and it went stale
 * the first time the file service was rearranged.
 *
 * Storing only a filename also keeps a caller-supplied URL out of the
 * database, so there is no `javascript:` or internal address to echo back at
 * the UI later.
 */

/**
 * Image extensions an uploaded image may have.
 *
 * Shared by every uploaded image this API records a name for: category icons
 * and profile avatars. One list, because the database check constraints and the
 * UI proxy are all kept in step with it, and a second list would drift.
 *
 * `svg` is allowed. An SVG is a document that can carry script, so it is only
 * safe where it is served: the UI reads these through its own /uploads proxy,
 * which sends every file with a `sandbox` Content-Security-Policy, and an
 * `<img>` never runs an SVG's script. This API stores the name and never
 * serves the file.
 */
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg'] as const;

/** A bare filename: no slash, no backslash, no `..`, and a known extension. */
export const IMAGE_FILENAME_PATTERN = new RegExp(
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\\.(${IMAGE_EXTENSIONS.join('|')})$`,
  'i',
);
