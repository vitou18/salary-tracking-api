import { z } from '../../lib/zod';
import { CURRENCIES, LANGUAGES, DEFAULT_TIMEZONE } from '../../config/constants';

/**
 * PLAN 11: the Zod schema is written first and becomes both the runtime check
 * and the OpenAPI definition, so the docs cannot drift from the code.
 */

/**
 * Passwords: at least 12 characters, and anything a person can type.
 *
 * No composition rules (an upper case letter, a digit, a symbol). They push
 * people towards `Password1!` and NIST SP 800-63B advises against them; length
 * is what actually helps. 12 rather than 8 because the iteration count
 * affordable on the Workers free plan is low, so the password itself has to
 * carry more of the weight (docs/setup/runtime-measurements.md).
 *
 * The upper bound is there so nobody can spend the Worker's CPU budget by
 * posting a megabyte to hash.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/**
 * Exported because the profile module (M10) changes a password under the same
 * rules registration sets. Two copies of "at least twelve characters" is two
 * places to forget when the rule changes.
 */
export const passwordRule = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(PASSWORD_MAX_LENGTH, `must be at most ${PASSWORD_MAX_LENGTH} characters`)
  .refine((value) => value.trim().length > 0, 'must not be only spaces')
  .openapi({ example: 'correct horse battery staple' });

/**
 * Addresses are stored in a `citext` column, so case does not matter, but they
 * are lower-cased and trimmed here anyway: the address is echoed back in the
 * profile and in the reset email, and it should read the way it was typed
 * rather than the way it was stored.
 */
const email = z
  .string()
  .trim()
  .toLowerCase()
  .email('must be an email address')
  .max(254, 'must be at most 254 characters')
  .openapi({ example: 'sok@example.com' });

export const fullNameRule = z
  .string()
  .trim()
  .min(1, 'is required')
  .max(120, 'must be at most 120 characters')
  .openapi({ example: 'Sok Dara' });

/**
 * An IANA name, checked against what this runtime actually knows rather than
 * against a list kept by hand -- "today" and "this month" are worked out in it,
 * so an unknown name would quietly produce the wrong month boundaries.
 */
export const timezoneRule = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, 'must be an IANA time zone name')
  .openapi({ example: DEFAULT_TIMEZONE });

/** The profile, and the only thing an auth endpoint ever returns. */
export const userResponseSchema = z.object({
  id: z.string().uuid().openapi({ example: '6c3a1e8e-5f1b-4a6b-9e11-0c2c0a9d5a21' }),
  email: z.string().email().openapi({ example: 'sok@example.com' }),
  fullName: z.string().openapi({ example: 'Sok Dara' }),
  defaultCurrency: z.enum(CURRENCIES).openapi({ example: 'USD' }),
  language: z.enum(LANGUAGES).openapi({ example: 'en' }),
  timezone: z.string().openapi({ example: DEFAULT_TIMEZONE }),
  darkMode: z.boolean().openapi({ example: false }),
  /**
   * The bare filename of the profile picture, or `null`. Compose the URL on
   * your own side, exactly as for a category icon; this API serves no files
   * and returns no URL.
   */
  avatar: z.string().nullable().openapi({ example: 'a3f1c0-avatar.png' }),
  createdAt: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
});

export type UserResponse = z.infer<typeof userResponseSchema>;

export const registerBodySchema = z
  .object({
    email,
    password: passwordRule,
    fullName: fullNameRule,
    /** Preselected for new spending items; changeable later in the profile. */
    defaultCurrency: z.enum(CURRENCIES).default('USD'),
    language: z.enum(LANGUAGES).default('en'),
    timezone: timezoneRule.default(DEFAULT_TIMEZONE),
  })
  .strict()
  // A password that contains the address is the single most common weak
  // choice, and the only one worth refusing without a breach list to check.
  .refine(
    (value) => !value.password.toLowerCase().includes(value.email.split('@')[0] ?? '\u0000'),
    { message: 'must not contain your email address', path: ['password'] },
  );

export type RegisterBody = z.infer<typeof registerBodySchema>;

export const loginBodySchema = z
  .object({
    email,
    // Not `password`: an existing account may predate a change to the rules,
    // and the reply to a wrong password must be the same either way. Checking
    // the length here would tell an attacker which guesses were even possible.
    password: z.string().min(1, 'is required').max(PASSWORD_MAX_LENGTH),
  })
  .strict();

export type LoginBody = z.infer<typeof loginBodySchema>;

export const forgotPasswordBodySchema = z.object({ email }).strict();

export type ForgotPasswordBody = z.infer<typeof forgotPasswordBodySchema>;

export const resetPasswordBodySchema = z
  .object({
    token: z
      .string()
      .min(16, 'is not a valid reset token')
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/, 'is not a valid reset token')
      .openapi({ example: 'yR8n...' }),
    password: passwordRule,
  })
  .strict();

export type ResetPasswordBody = z.infer<typeof resetPasswordBodySchema>;

/** One row of `GET /auth/sessions`. */
export const sessionResponseSchema = z.object({
  id: z.string().uuid().openapi({ example: 'd4f0f0a4-9f34-4e4f-9b5e-2b4a3c1d0e9f' }),
  /** True for the session making the request, so the UI can label "This device". */
  current: z.boolean().openapi({ example: true }),
  userAgent: z
    .string()
    .nullable()
    .openapi({ example: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }),
  createdAt: z.string().datetime().openapi({ example: '2026-12-01T08:00:00.000Z' }),
  lastSeenAt: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
  expiresAt: z.string().datetime().openapi({ example: '2027-01-16T03:14:15.000Z' }),
});

export type SessionResponse = z.infer<typeof sessionResponseSchema>;

export const sessionIdParamsSchema = z.object({
  id: z.string().uuid('is not a valid session id'),
});

/**
 * `POST /auth/forgot-password` answers the same whether or not the address
 * exists, so the body says what was done, not what was found (PLAN section 4).
 */
export const forgotPasswordResponseSchema = z.object({
  message: z.string().openapi({
    example: 'If that address has an account, a reset link is on its way.',
  }),
});
