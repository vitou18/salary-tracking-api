import type { Sql, Tx } from '../../lib/db';
import { withUser, withoutUser } from '../../lib/db';
import { passwordPolicy, type AppEnv } from '../../config/env';
import { PASSWORD_RESET_TTL_MINUTES } from '../../config/constants';
import { DEFAULT_CATEGORIES } from '../../../drizzle/schema/categories';
import {
  createToken,
  hashPassword,
  needsRehash,
  sha256Hex,
  verifyPassword,
} from '../../lib/password';
import { sendMail } from '../../lib/mailer';
import { sessionExpiry } from '../../lib/session-cookie';
import { ConflictError, NotFoundError, UnauthenticatedError } from '../../lib/errors';
import { maskEmail, type Logger } from '../../lib/logger';
import type {
  ForgotPasswordBody,
  LoginBody,
  RegisterBody,
  ResetPasswordBody,
  SessionResponse,
  UserResponse,
} from './auth.schema';

/**
 * Auth and accounts (PLAN M2). Four rules shape everything here:
 *
 * 1. **The database decides who you are.** Every statement that touches a
 *    user's own rows runs inside `withUser`, so row-level security filters
 *    first and a forgotten `where user_id = ...` cannot leak anything. The only
 *    exceptions are the three `auth_find_*` functions, which exist precisely
 *    because the user is not known yet (drizzle/migrations/0001).
 * 2. **No token is ever returned in a response body** (PLAN section 7). Session
 *    tokens leave only as the `st_session` cookie; reset tokens leave only by
 *    email.
 * 3. **Only hashes are stored.** Sessions and reset links keep the SHA-256 of
 *    their token, so a leaked row cannot be replayed (PLAN section 6).
 * 4. **A wrong address and a wrong password are indistinguishable**, in the
 *    reply and in how long it takes.
 */

/**
 * Columns of `users` that make up the profile. An array rather than a string:
 * postgres.js renders `${sql(columns)}` as a quoted identifier list, so no part
 * of these queries is ever built by concatenating SQL.
 */
export const USER_COLUMNS = [
  'id',
  'email',
  'full_name',
  'default_currency',
  'language',
  'timezone',
  'dark_mode',
  'avatar',
  'created_at',
] as const;

export interface UserRow {
  id: string;
  email: string;
  full_name: string;
  default_currency: UserResponse['defaultCurrency'];
  language: UserResponse['language'];
  timezone: string;
  dark_mode: boolean;
  avatar: string | null;
  created_at: Date;
}

interface SessionRow {
  id: string;
  user_agent: string | null;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
}

/** What a successful register or login hands back to the controller. */
export interface SignedInUser {
  user: UserResponse;
  /** Raw session token. The controller signs it into the cookie; nothing else sees it. */
  token: string;
  expiresAt: Date;
}

export interface AuthenticatedSession {
  sessionId: string;
  user: UserResponse;
}

/** Request details worth keeping on the session row, for "sign out other devices". */
export interface SessionOrigin {
  userAgent?: string | undefined;
}

/**
 * Exported with `UserRow` and `USER_COLUMNS` so the profile module (M10) hands
 * back the same profile this one does. "What is a user" has to have exactly one
 * answer, or PATCH /me and login start disagreeing about a field.
 */
export function toUserResponse(row: UserRow): UserResponse {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    defaultCurrency: row.default_currency,
    language: row.language,
    timezone: row.timezone,
    darkMode: row.dark_mode,
    avatar: row.avatar,
    createdAt: row.created_at.toISOString(),
  };
}

/** A long user agent is a fingerprint, not information; 200 characters is plenty. */
function trimUserAgent(userAgent: string | undefined): string | null {
  if (!userAgent) return null;
  const trimmed = userAgent.trim().slice(0, 200);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Creates the session row and returns the token. The token is generated here
 * and only its SHA-256 reaches Postgres.
 */
async function startSession(
  tx: Tx,
  userId: string,
  origin: SessionOrigin,
): Promise<{ token: string; expiresAt: Date }> {
  const token = createToken();
  const expiresAt = sessionExpiry();

  await tx`
    insert into sessions (user_id, token_hash, expires_at, user_agent)
    values (${userId}, ${await sha256Hex(token)}, ${expiresAt}, ${trimUserAgent(origin.userAgent)})
  `;

  return { token, expiresAt };
}

/**
 * Register: one transaction creates the account, its six default categories,
 * its income settings, its alert settings and its first session (PLAN 2.1).
 * Either the whole account exists or none of it does.
 *
 * The id is generated here rather than by `default gen_random_uuid()`, which is
 * what lets the insert satisfy the `users_own` policy's `with check
 * (id = app_current_user_id())`: `app.user_id` has to be set before the row
 * exists, so the API has to know the id first.
 */
export async function register(
  sql: Sql,
  env: AppEnv,
  input: RegisterBody,
  origin: SessionOrigin,
): Promise<SignedInUser> {
  const id = crypto.randomUUID();
  // Outside the transaction: hashing takes milliseconds of CPU and there is no
  // reason to hold a database transaction open across it.
  const passwordHash = await hashPassword(input.password, passwordPolicy(env));

  try {
    return await withUser(sql, id, async (tx) => {
      const [created] = await tx<UserRow[]>`
        insert into users (id, email, password_hash, full_name, default_currency, language, timezone)
        values (
          ${id}, ${input.email}, ${passwordHash}, ${input.fullName},
          ${input.defaultCurrency}, ${input.language}, ${input.timezone}
        )
        returning ${tx(USER_COLUMNS)}
      `;

      if (!created) throw new Error('insert into users returned no row');

      await tx`
        insert into categories ${tx(
          DEFAULT_CATEGORIES.map((category) => ({
            user_id: id,
            name: category.name,
            color: category.color,
            sort_order: category.sortOrder,
          })),
          'user_id',
          'name',
          'color',
          'sort_order',
        )}
      `;

      // Both settings rows take their defaults from the schema, so the user id
      // is all they need. They exist from the start so every later read can
      // assume a row rather than coping with its absence.
      await tx`insert into income_settings (user_id) values (${id})`;
      await tx`insert into alert_settings (user_id) values (${id})`;

      const session = await startSession(tx, id, origin);

      return { user: toUserResponse(created), ...session };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'users_email_key')) {
      throw new ConflictError('An account with that email address already exists.', [
        { field: 'email', issue: 'is already registered' },
      ]);
    }
    throw error;
  }
}

/**
 * Login. A wrong address and a wrong password give the same 401, and take
 * about the same time: when no account matches, a hash is still verified
 * against a throwaway value so the reply is not noticeably faster.
 */
export async function login(
  sql: Sql,
  env: AppEnv,
  input: LoginBody,
  origin: SessionOrigin,
  log: Logger,
): Promise<SignedInUser> {
  const policy = passwordPolicy(env);

  const [account] = await withoutUser(
    sql,
    (tx) => tx<{ id: string; password_hash: string }[]>`
      select id, password_hash from auth_find_user_by_email(${input.email})
    `,
  );

  if (!account) {
    await verifyPassword(input.password, decoyHash(policy.iterations), policy);
    log.warn('login failed: no such account', { email: maskEmail(input.email) });
    throw new UnauthenticatedError('That email or password is not right.', 'INVALID_CREDENTIALS');
  }

  if (!(await verifyPassword(input.password, account.password_hash, policy))) {
    log.warn('login failed: wrong password', { userId: account.id });
    throw new UnauthenticatedError('That email or password is not right.', 'INVALID_CREDENTIALS');
  }

  // Raising the iteration count, or rotating the pepper, upgrades each account
  // the next time its owner signs in -- the only moment the password is in hand.
  const rehashed = (await needsRehash(account.password_hash, policy))
    ? await hashPassword(input.password, policy)
    : null;

  return withUser(sql, account.id, async (tx) => {
    if (rehashed) {
      await tx`update users set password_hash = ${rehashed} where id = ${account.id}`;
      log.info('password hash upgraded', { userId: account.id });
    }

    const [user] = await tx<UserRow[]>`select ${tx(USER_COLUMNS)} from users`;
    if (!user) throw new UnauthenticatedError('That email or password is not right.');

    const session = await startSession(tx, account.id, origin);
    return { user: toUserResponse(user), ...session };
  });
}

/**
 * Resumes a session from the cookie token: one transaction looks the session
 * up, loads the profile, and pushes the sliding expiry out.
 *
 * Returns `null` for anything unusable -- unknown, expired, or belonging to a
 * deleted user -- so the middleware can answer 401 without telling the caller
 * which it was. Expiry is enforced inside `auth_find_session` as well, so an
 * expired cookie cannot be used even if this forgets to check.
 */
export async function resumeSession(sql: Sql, token: string): Promise<AuthenticatedSession | null> {
  const tokenHash = await sha256Hex(token);

  return sql.begin(async (tx) => {
    const [session] = await tx<{ session_id: string; user_id: string; last_seen_at: Date }[]>`
      select session_id, user_id, last_seen_at from auth_find_session(${tokenHash})
    `;

    if (!session) return null;

    await tx`select set_config('app.user_id', ${session.user_id}, true)`;

    const [user] = await tx<UserRow[]>`select ${tx(USER_COLUMNS)} from users`;
    if (!user) return null;

    // The expiry slides, but writing on every request would add a round trip
    // and a row version to each one. Once an hour keeps a 30-day session alive
    // for anyone using the app at all, which is what sliding is for.
    if (Date.now() - session.last_seen_at.getTime() > 60 * 60 * 1000) {
      await tx`
        update sessions
           set last_seen_at = now(), expires_at = ${sessionExpiry()}
         where id = ${session.session_id}
      `;
    }

    return { sessionId: session.session_id, user: toUserResponse(user) };
  });
}

/** Logout: delete this session row. The controller clears the cookie. */
export async function endSession(sql: Sql, userId: string, sessionId: string): Promise<void> {
  await withUser(sql, userId, async (tx) => {
    await tx`delete from sessions where id = ${sessionId}`;
  });
}

export async function listSessions(
  sql: Sql,
  userId: string,
  currentSessionId: string,
): Promise<SessionResponse[]> {
  const rows = await withUser(
    sql,
    userId,
    // No `where user_id = ...`: the policy has already limited this to one
    // user's rows, and repeating it here would suggest the filter is what makes
    // it safe.
    (tx) => tx<SessionRow[]>`
      select id, user_agent, created_at, last_seen_at, expires_at
        from sessions
       where expires_at > now()
       order by last_seen_at desc
    `,
  );

  return rows.map((row) => ({
    id: row.id,
    current: row.id === currentSessionId,
    userAgent: row.user_agent,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  }));
}

/**
 * Sign out one other device. Deleting the current session is allowed and is
 * the same as logging out; the controller clears the cookie when that happens.
 */
export async function revokeSession(sql: Sql, userId: string, sessionId: string): Promise<void> {
  const deleted = await withUser(
    sql,
    userId,
    (tx) => tx`delete from sessions where id = ${sessionId} returning id`,
  );

  // Another user's session id gets the same 404 as one that does not exist:
  // the policy hid the row, and the answer should not reveal that it is there.
  if (deleted.count === 0) throw new NotFoundError('session');
}

/**
 * Forgot password: store a hashed one-time token and email the link.
 *
 * Always reports success. Whether the address has an account is exactly what
 * an attacker wants to learn, and there is no way to be helpful about it
 * without answering that question (PLAN section 4).
 */
export async function requestPasswordReset(
  sql: Sql,
  env: AppEnv,
  input: ForgotPasswordBody,
  log: Logger,
): Promise<void> {
  const [account] = await withoutUser(
    sql,
    (tx) => tx<{ id: string }[]>`select id from auth_find_user_by_email(${input.email})`,
  );

  if (!account) {
    log.info('password reset requested for an unknown address', {
      email: maskEmail(input.email),
    });
    return;
  }

  const token = createToken();
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

  await withUser(sql, account.id, async (tx) => {
    // `password_resets_one_live_per_user` allows a single unused row per user,
    // so asking again replaces the previous link rather than leaving several
    // valid at once.
    await tx`delete from password_resets where used_at is null`;
    await tx`
      insert into password_resets (user_id, token_hash, expires_at)
      values (${account.id}, ${await sha256Hex(token)}, ${expiresAt})
    `;
  });

  const link = `${env.appBaseUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(token)}`;

  const result = await sendMail(env, log, {
    to: input.email,
    subject: 'Reset your Salary Tracking password',
    text: [
      'Someone asked to reset the password for this Salary Tracking account.',
      '',
      `Open this link within ${PASSWORD_RESET_TTL_MINUTES} minutes to choose a new one:`,
      link,
      '',
      'The link can be used once. If you did not ask for this, you can ignore',
      'this email -- your password has not changed.',
    ].join('\n'),
  });

  if (!result.sent) {
    // The caller is told nothing either way, so this is only ever a log line.
    // In development, where no SMTP server is configured, the link is printed
    // so the reset flow can be walked through by hand.
    log.warn('password reset email not sent', { reason: result.reason, userId: account.id });
    if (env.environment === 'development') log.debug('password reset link', { link });
  }
}

/**
 * Reset: check the one-time token, set the new hash, and delete every session
 * of that user, including the one that asked (PLAN section 4). Whoever reset
 * the password signs in again afterwards; anyone else is thrown out.
 */
export async function resetPassword(
  sql: Sql,
  env: AppEnv,
  input: ResetPasswordBody,
  log: Logger,
): Promise<void> {
  const tokenHash = await sha256Hex(input.token);

  const [reset] = await withoutUser(
    sql,
    (tx) => tx<{ reset_id: string; user_id: string }[]>`
      select reset_id, user_id from auth_find_password_reset(${tokenHash})
    `,
  );

  // Unknown, already used and expired are one answer, for the same reason the
  // login reply is: each distinction is something to probe for.
  if (!reset) {
    throw new UnauthenticatedError('That reset link is no longer valid.', 'INVALID_CREDENTIALS');
  }

  const passwordHash = await hashPassword(input.password, passwordPolicy(env));

  await withUser(sql, reset.user_id, async (tx) => {
    // Marking the row used in the same transaction as the password change is
    // what makes the link one-time: two requests racing with the same token
    // both pass `auth_find_password_reset`, but only one can update this row,
    // and the second then finds `used_at` already set.
    const marked = await tx`
      update password_resets set used_at = now()
       where id = ${reset.reset_id} and used_at is null
       returning id
    `;
    if (marked.count === 0) {
      throw new UnauthenticatedError('That reset link is no longer valid.', 'INVALID_CREDENTIALS');
    }

    await tx`update users set password_hash = ${passwordHash}, updated_at = now()`;
    await tx`delete from sessions`;
  });

  log.info('password reset', { userId: reset.user_id });
}

/**
 * A well-formed hash that no password matches, used to spend the same CPU on
 * an unknown address as on a known one. Built once per isolate: its only job is
 * to take the same time, and the salt plays no part in that.
 */
const decoys = new Map<number, string>();

function decoyHash(iterations: number): string {
  const cached = decoys.get(iterations);
  if (cached) return cached;

  // Two details matter, and both are about making `verifyPassword` do the work
  // rather than bail out early:
  //
  //   - the iteration count is the configured one, because that is what a real
  //     account's hash carries;
  //   - the pepper id is `none`, not a made-up one. An id matching no
  //     configured pepper is unverifiable, so `verifyPassword` returns before
  //     deriving anything -- which is exactly the fast path being avoided here.
  //     `none` derives without a pepper, one cheap HMAC short of the real cost.
  //
  // The stored hash below is 33 bytes rather than 32, so the comparison can
  // never match whatever is derived.
  const built = [
    'pbkdf2',
    'sha256',
    String(iterations),
    'none',
    'ZGVjb3lzYWx0ZGVjb3lzYQ',
    'ZGVjb3loYXNoZGVjb3loYXNoZGVjb3loYXNoZGVjb3lo',
  ].join('$');

  decoys.set(iterations, built);
  return built;
}

/** Postgres raises 23505 with the index name in `constraint_name`. */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; constraint_name?: unknown };
  return candidate.code === '23505' && candidate.constraint_name === constraint;
}
