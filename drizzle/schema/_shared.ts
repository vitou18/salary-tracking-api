import { customType, numeric, pgEnum, timestamp } from 'drizzle-orm/pg-core';

/**
 * Column types and enums shared by more than one table.
 *
 * Column names are not written out: `casing: 'snake_case'` in
 * `drizzle.config.ts` turns `passwordHash` into `password_hash`.
 */

/**
 * Case-insensitive text, for email. Comparing `citext` means an address can be
 * stored as the user typed it while `where email = $1` still matches whatever
 * case they type next time -- without `lower()` on both sides of every query
 * and the index it would otherwise need.
 *
 * The extension is installed by drizzle/bootstrap/01-salary-app-role.sql.
 */
export const citext = customType<{ data: string; driverData: string }>({
  dataType: () => 'citext',
});

/**
 * Money. `numeric(14,2)` in Postgres and a string in JavaScript, never a float
 * (PLAN section 6). Up to 999,999,999,999.99, which covers KHR amounts
 * comfortably -- a million US dollars is about four billion riel.
 *
 * postgres.js returns numeric as a string already, so nothing is lost on the
 * way out either.
 */
export function money(name?: string) {
  return name ? numeric(name, { precision: 14, scale: 2 }) : numeric({ precision: 14, scale: 2 });
}

/** `timestamptz`, so "when" is never ambiguous (PLAN section 6). */
export function timestamptz(name?: string) {
  return name ? timestamp(name, { withTimezone: true }) : timestamp({ withTimezone: true });
}

export const createdAt = () => timestamptz('created_at').notNull().defaultNow();
export const updatedAt = () => timestamptz('updated_at').notNull().defaultNow();

/**
 * The two currencies. Every amount carries one, and totals, limits and alerts
 * are worked out per currency and never added across them (PLAN section 2 --
 * conversion between them is explicitly out of scope).
 */
export const currencyEnum = pgEnum('currency', ['USD', 'KHR']);

/** Profile language: English or Khmer. */
export const languageEnum = pgEnum('language', ['en', 'km']);

/** How a spending item was paid for. */
export const paymentMethodEnum = pgEnum('payment_method', ['cash', 'card', 'bank', 'other']);

/**
 * `fixed`: the same income every month.
 * `monthly`: it varies, so each month is expected to be entered.
 * Either way a `monthly_incomes` row overrides the default for that month.
 */
export const incomeModeEnum = pgEnum('income_mode', ['fixed', 'monthly']);

/**
 * `auto`: the daily limit is month income / days in month.
 * `custom`: the user set their own figure, per currency.
 */
export const dailyLimitModeEnum = pgEnum('daily_limit_mode', ['auto', 'custom']);
