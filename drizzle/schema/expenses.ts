import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAt,
  currencyEnum,
  money,
  paymentMethodEnum,
  timestamptz,
  updatedAt,
} from './_shared';
import { users } from './auth';
import { categories } from './categories';

/**
 * Spending, and the monthly repeats that create it (PLAN section 6).
 */

export const recurringExpenses = pgTable(
  'recurring_expenses',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** Paired with user_id in a composite foreign key -- see below. */
    categoryId: uuid().notNull(),

    name: text().notNull(),
    currency: currencyEnum().notNull(),
    amount: money().notNull(),

    /** Capped at 28 so the repeat lands in every month, February included. */
    dayOfMonth: smallint().notNull(),

    paymentMethod: paymentMethodEnum().notNull().default('cash'),

    active: boolean().notNull().default(true),

    /**
     * First of the month this last created an expense for. The daily Cron
     * Trigger compares it before inserting, which is what makes the job safe to
     * run twice (PLAN 6.1).
     */
    lastRunMonth: date(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // (user_id, category_id) -> categories(user_id, id), not category_id
    // alone: a plain foreign key would happily accept another user's category
    // id, since row-level security does not police what a foreign key points
    // at. Restricted rather than cascading, because deleting a category that
    // still drives a repeat should archive the category rather than silently
    // stop the repeat (PLAN 5.1).
    foreignKey({
      name: 'recurring_expenses_category_fk',
      columns: [table.userId, table.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }).onDelete('restrict'),
    index('recurring_expenses_user_idx').on(table.userId),
    index('recurring_expenses_category_idx').on(table.userId, table.categoryId),
    // What the daily job scans: active repeats not yet run for this month.
    index('recurring_expenses_due_idx')
      .on(table.dayOfMonth, table.lastRunMonth)
      .where(sql`active`),
    check('recurring_expenses_day_range', sql`day_of_month between 1 and 28`),
    check('recurring_expenses_amount_positive', sql`amount > 0`),
    check('recurring_expenses_name_not_blank', sql`length(btrim(name)) > 0`),
    check(
      'recurring_expenses_last_run_is_first',
      sql`last_run_month is null or date_trunc('month', last_run_month) = last_run_month`,
    ),
  ],
);

export const expenses = pgTable(
  'expenses',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** Paired with user_id in a composite foreign key -- see below. */
    categoryId: uuid().notNull(),

    name: text().notNull(),
    currency: currencyEnum().notNull(),
    amount: money().notNull(),

    /**
     * When it was spent, as an instant. Which day and month that falls in is
     * worked out in the user's timezone, not the server's (PLAN section 6), so
     * 23:59 and 00:01 land on the days the user expects.
     */
    spentAt: timestamptz().notNull().defaultNow(),

    paymentMethod: paymentMethodEnum().notNull().default('cash'),

    note: text(),

    /**
     * Set when the daily job created this from a repeat. Null for anything
     * entered by hand. Set null rather than cascading if the repeat is deleted:
     * the spending still happened.
     */
    recurringId: uuid().references(() => recurringExpenses.id, { onDelete: 'set null' }),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // (user_id, category_id) -> categories(user_id, id). Restricted: a
    // category that has spending is archived, never deleted (PLAN section 6).
    foreignKey({
      name: 'expenses_category_fk',
      columns: [table.userId, table.categoryId],
      foreignColumns: [categories.userId, categories.id],
    }).onDelete('restrict'),
    // The list and report queries: newest first within a month (PLAN section 6).
    index('expenses_user_spent_at_idx').on(table.userId, table.spentAt.desc()),
    index('expenses_user_category_idx').on(table.userId, table.categoryId),
    // Name search (`?q=coffee`) without a sequential scan per request. Trigrams
    // only, with no user_id column: mixing a uuid into a GIN index would need
    // btree_gin as well, and row-level security has already cut the search down
    // to one user's rows before this index is consulted.
    index('expenses_name_trgm_idx').using('gin', sql`lower(${table.name}) gin_trgm_ops`),
    // Lets the daily job check "did this repeat already run for this month"
    // against the expenses it created.
    index('expenses_recurring_idx')
      .on(table.recurringId, table.spentAt)
      .where(sql`recurring_id is not null`),
    check('expenses_amount_positive', sql`amount > 0`),
    check('expenses_name_not_blank', sql`length(btrim(name)) > 0`),
  ],
);

export type Expense = typeof expenses.$inferSelect;
export type NewExpense = typeof expenses.$inferInsert;
export type RecurringExpense = typeof recurringExpenses.$inferSelect;
