import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, currencyEnum, incomeModeEnum, money, updatedAt } from './_shared';
import { users } from './auth';

/**
 * Income. One settings row per user holds the default for each currency; a
 * `monthly_incomes` row overrides that currency's default for one month
 * (PLAN section 6).
 */

export const incomeSettings = pgTable(
  'income_settings',
  {
    /** One row per user, so the user id is the key. */
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),

    mode: incomeModeEnum().notNull().default('fixed'),

    /**
     * Null means "no income in this currency". A user paid only in riel leaves
     * `default_usd` null, and USD totals are then simply absent rather than
     * being shown as zero.
     */
    defaultUsd: money('default_usd'),
    defaultKhr: money('default_khr'),

    /** Day of the month wages arrive. Capped at 28 so every month has one. */
    payday: smallint().notNull().default(1),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  () => [
    check('income_settings_payday_range', sql`payday between 1 and 28`),
    check('income_settings_default_usd_nonneg', sql`default_usd is null or default_usd >= 0`),
    check('income_settings_default_khr_nonneg', sql`default_khr is null or default_khr >= 0`),
  ],
);

export const monthlyIncomes = pgTable(
  'monthly_incomes',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** Always the first of the month; the check below enforces it. */
    month: date().notNull(),

    currency: currencyEnum().notNull(),

    amount: money().notNull(),

    note: text(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // One override per month per currency -- the rest of a month's income
    // still comes from the default (PLAN section 6).
    uniqueIndex('monthly_incomes_user_month_currency_key').on(
      table.userId,
      table.month,
      table.currency,
    ),
    // The /monthly-incomes?year= listing.
    index('monthly_incomes_user_month_idx').on(table.userId, table.month),
    check('monthly_incomes_month_is_first', sql`date_trunc('month', month) = month`),
    check('monthly_incomes_amount_nonneg', sql`amount >= 0`),
  ],
);
