/**
 * Every table in the schema. `drizzle.config.ts` points at this file, so a
 * table that is not exported here does not exist as far as migrations are
 * concerned.
 *
 * The nine tables of PLAN section 6:
 *   auth       users, sessions, password_resets
 *   categories categories
 *   income     income_settings, monthly_incomes
 *   expenses   expenses, recurring_expenses
 *   alerts     alert_settings
 */

export * from './_shared';
export * from './auth';
export * from './categories';
export * from './income';
export * from './expenses';
export * from './alerts';
