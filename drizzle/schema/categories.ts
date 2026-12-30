import { sql } from 'drizzle-orm';
import {
  char,
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAt, currencyEnum, money, timestamptz, updatedAt } from './_shared';
import { users } from './auth';

/**
 * Spending categories. Six defaults are copied in on register, and each can
 * carry an optional monthly budget (PLAN section 6).
 */

export const categories = pgTable(
  'categories',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    name: text().notNull(),

    /** `#rrggbb`, lower case. The UI picks from a fixed palette. */
    color: char({ length: 7 }).notNull(),

    /**
     * The bare filename of an uploaded icon, or null. Never a URL: the host is
     * composed on the way out (`UPLOADS_BASE_URL`), so moving the file service
     * is one edit rather than an update over every row -- and a user-supplied
     * URL never reaches the database.
     */
    icon: text(),

    /** Null means no budget, so this category never raises an over-budget alert. */
    monthlyBudget: money('monthly_budget'),

    /** Which currency the budget is in; budgets are never compared across them. */
    budgetCurrency: currencyEnum().notNull().default('USD'),

    sortOrder: integer().notNull().default(0),

    /**
     * Deleting a category that has spending archives it instead, so old reports
     * keep their names and colours (PLAN section 6). An archived category is
     * hidden from pickers but still joins to its expenses.
     */
    archivedAt: timestamptz(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Unique per user, case-insensitively: "Food" and "food" are one category.
    uniqueIndex('categories_user_name_key').on(table.userId, sql`lower(${table.name})`),
    // Redundant on its own -- id is already the primary key -- but it gives
    // expenses and recurring_expenses something to point a composite foreign
    // key at, which is what stops one user attaching their spending to another
    // user's category. See drizzle/schema/expenses.ts.
    unique('categories_user_id_id_key').on(table.userId, table.id),
    index('categories_user_sort_idx').on(table.userId, table.sortOrder),
    check('categories_color_format', sql`color ~ '^#[0-9a-f]{6}$'`),
    check('categories_name_not_blank', sql`length(btrim(name)) > 0`),
    check('categories_budget_positive', sql`monthly_budget is null or monthly_budget > 0`),
    // A backstop for the Zod rule, so a filename can never arrive by another
    // route: no slash, no backslash, no '..', and a known image extension.
    // 'svg' is absent on purpose -- see ICON_EXTENSIONS in config/constants.ts.
    check(
      'categories_icon_filename',
      sql`icon is null or (icon ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,122}[.](png|jpg|jpeg|webp|avif|gif)$' and icon not like '%..%')`,
    ),
  ],
);

export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;

/** Copied into `categories` for every new account (PLAN 1.1). */
export const DEFAULT_CATEGORIES: ReadonlyArray<{
  name: string;
  color: string;
  sortOrder: number;
}> = [
  { name: 'Food', color: '#ef4444', sortOrder: 1 },
  { name: 'Transport', color: '#f59e0b', sortOrder: 2 },
  { name: 'Housing', color: '#3b82f6', sortOrder: 3 },
  { name: 'Utilities', color: '#10b981', sortOrder: 4 },
  { name: 'Health', color: '#8b5cf6', sortOrder: 5 },
  { name: 'Other', color: '#64748b', sortOrder: 6 },
];
