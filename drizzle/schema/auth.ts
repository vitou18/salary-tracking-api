import { sql } from 'drizzle-orm';
import { boolean, char, check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, currencyEnum, languageEnum, timestamptz, updatedAt } from './_shared';
import { DEFAULT_TIMEZONE } from '../../src/config/constants';

/**
 * Accounts, sessions and password resets. This API owns login outright; there
 * is no Supabase Auth (PLAN section 3).
 */

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),

    /** `citext`, so "Me@Example.com" and "me@example.com" are one account. */
    email: citext().notNull(),

    /**
     * `pbkdf2$sha256$<iterations>$<salt>$<hash>` -- see src/lib/password.ts.
     * The iteration count travels with the hash so it can be raised later
     * without locking anyone out.
     */
    passwordHash: text().notNull(),

    fullName: text().notNull(),

    /** Preselected for new spending items and incomes. */
    defaultCurrency: currencyEnum().notNull().default('USD'),

    language: languageEnum().notNull().default('en'),

    /**
     * An IANA name. "Today" and "this month" are worked out here, not from the
     * server clock (PLAN section 6).
     */
    timezone: text().notNull().default(DEFAULT_TIMEZONE),

    darkMode: boolean().notNull().default(false),

    /**
     * The bare filename of an uploaded profile picture, or null. Never a URL
     * and never a path: the client composes the URL, exactly as it does for a
     * category icon. See lib/uploaded-image.ts for the one rule both share.
     */
    avatar: text(),

    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // citext makes this case-insensitive without lower() on both sides.
    uniqueIndex('users_email_key').on(table.email),
    // A backstop for the Zod rule, so a filename can never arrive by another
    // route: no slash, no backslash, no '..', and a known image extension.
    // Kept in step with IMAGE_EXTENSIONS in config/constants.ts, and with
    // categories_icon_filename, which is the same rule on the same kind of value.
    check(
      'users_avatar_filename',
      sql`avatar is null or (avatar ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,122}[.](png|jpg|jpeg|webp|avif|gif|svg)$' and avatar not like '%..%')`,
    ),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /**
     * SHA-256 hex of the cookie value, never the value itself, so a leaked
     * database row cannot be replayed as a session (PLAN section 6).
     */
    tokenHash: char({ length: 64 }).notNull(),

    /** Sliding: 30 days, pushed out whenever the session is used. */
    expiresAt: timestamptz().notNull(),
    lastSeenAt: timestamptz().notNull().defaultNow(),

    /** Shown in "sign out other devices". Truncated by the service. */
    userAgent: text(),

    createdAt: createdAt(),
  },
  (table) => [
    // Every authenticated request looks a session up by this.
    uniqueIndex('sessions_token_hash_key').on(table.tokenHash),
    // "List my sessions", and deleting the rest on a password change.
    index('sessions_user_id_idx').on(table.userId),
    // The daily job sweeps expired rows (PLAN M11).
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid().primaryKey().defaultRandom(),

    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    /** SHA-256 hex of the token in the emailed link. */
    tokenHash: char({ length: 64 }).notNull(),

    /** 30 minutes (PLAN section 6). */
    expiresAt: timestamptz().notNull(),

    /** Set when redeemed, so a link works exactly once. */
    usedAt: timestamptz(),

    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('password_resets_token_hash_key').on(table.tokenHash),
    index('password_resets_user_id_idx').on(table.userId),
    index('password_resets_expires_at_idx').on(table.expiresAt),
    // Only one live request per user at a time: asking again replaces the
    // previous link rather than leaving several valid at once.
    uniqueIndex('password_resets_one_live_per_user')
      .on(table.userId)
      .where(sql`used_at is null`),
  ],
);
