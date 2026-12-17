import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, smallint, uuid } from 'drizzle-orm/pg-core';
import { createdAt, dailyLimitModeEnum, money, updatedAt } from './_shared';
import { users } from './auth';

/**
 * Alert settings, one row per user, created with defaults on register
 * (PLAN section 6). The alerts themselves are worked out per request from these
 * and the month's figures; nothing is stored.
 */
export const alertSettings = pgTable(
  'alert_settings',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** `auto` divides the month's income by its days; `custom` uses the figures below. */
    dailyLimitMode: dailyLimitModeEnum().notNull().default('auto'),

    /** Only read in `custom` mode. Null means no limit in that currency. */
    dailyLimitCustomUsd: money('daily_limit_custom_usd'),
    dailyLimitCustomKhr: money('daily_limit_custom_khr'),

    /** Warn when today's spending passes the daily limit. */
    notifyDailyOver: boolean().notNull().default(true),

    /** Warn when a category passes its monthly budget. */
    notifyCategoryOver: boolean().notNull().default(true),

    /** Warn at this share of the month's income (PLAN section 6: 50, 80, 90 or 100). */
    monthlyThresholdPct: smallint().notNull().default(80),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  () => [
    check('alert_settings_threshold_allowed', sql`monthly_threshold_pct in (50, 80, 90, 100)`),
    check(
      'alert_settings_daily_usd_positive',
      sql`daily_limit_custom_usd is null or daily_limit_custom_usd > 0`,
    ),
    check(
      'alert_settings_daily_khr_positive',
      sql`daily_limit_custom_khr is null or daily_limit_custom_khr > 0`,
    ),
    // In custom mode at least one currency needs a figure, or the setting says
    // nothing and the UI would show a limit of "none" while claiming it is set.
    check(
      'alert_settings_custom_needs_amount',
      sql`daily_limit_mode <> 'custom'
          or daily_limit_custom_usd is not null
          or daily_limit_custom_khr is not null`,
    ),
  ],
);

export type AlertSettings = typeof alertSettings.$inferSelect;
