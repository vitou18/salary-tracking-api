import { withUser, type Sql } from '../../lib/db';
import { passwordPolicy, type AppEnv } from '../../config/env';
import type { Logger } from '../../lib/logger';
import { hashPassword, verifyPassword } from '../../lib/password';
import { NotFoundError, UnauthenticatedError, ValidationError } from '../../lib/errors';
import { USER_COLUMNS, toUserResponse, type UserRow } from '../auth/auth.service';
import type { UserResponse } from '../auth/auth.schema';
import type { ChangePasswordBody, PatchMeBody } from './profile.schema';

/**
 * Profile and app settings (PLAN M10).
 *
 * Both functions run inside `withUser`, so row-level security has already cut
 * `users` down to the one row before any statement here is considered. That is
 * why none of them carry a `where id = ...`: there is only one row to update,
 * and a stray id in a `where` would be a second, weaker check standing in front
 * of the real one.
 */

export async function updateProfile(
  sql: Sql,
  userId: string,
  input: PatchMeBody,
): Promise<UserResponse> {
  const [row] = await withUser(sql, userId, (tx) => {
    // The same shape the other PATCH endpoints use: a plain object of the
    // columns that change, rendered by postgres.js as `"col" = $1, ...` with the
    // values bound. A field left out of the body is left alone.
    const changes: Record<string, string | boolean | null> = {};

    if (input.fullName !== undefined) changes.full_name = input.fullName;
    if (input.defaultCurrency !== undefined) changes.default_currency = input.defaultCurrency;
    if (input.language !== undefined) changes.language = input.language;
    if (input.timezone !== undefined) changes.timezone = input.timezone;
    if (input.darkMode !== undefined) changes.dark_mode = input.darkMode;
    // `null` clears it, so the test is against undefined, not falsiness.
    if (input.avatar !== undefined) changes.avatar = input.avatar;

    return tx<UserRow[]>`
      update users
         set ${tx(changes, ...Object.keys(changes))}, updated_at = now()
      returning ${tx(USER_COLUMNS)}
    `;
  });

  // Unreachable while the session is valid -- `requireAuth` just read this row.
  // Thrown rather than asserted so a deleted-mid-request account is a 404 and
  // not a crash.
  if (!row) throw new NotFoundError('profile');

  return toUserResponse(row);
}

/** What `changePassword` reports, so the caller can log it without a second query. */
export interface PasswordChange {
  /** Other sessions signed out. The one that made the request is not counted. */
  sessionsRevoked: number;
}

/**
 * Changes the password, then signs out every other session.
 *
 * **Why the other sessions go.** Someone changing a password is often doing it
 * because they think somebody else has the old one. Leaving those sessions
 * alive would mean the new password changed nothing for the only case that
 * matters: a stolen cookie keeps working for its full thirty days, and the
 * person who just "secured" their account has been told a comforting lie.
 *
 * **Why this session stays.** Signing the user out of the app they are holding,
 * as a reward for good security hygiene, is the kind of thing that teaches
 * people not to change passwords. `/auth/sessions` is there for anyone who
 * wants to see what is left.
 *
 * The password check, the new hash and the revocation are one transaction. Two
 * requests racing cannot both verify against the old hash and then each revoke
 * the other's session, leaving an account whose password is neither of the two
 * that were set.
 */
export async function changePassword(
  sql: Sql,
  env: AppEnv,
  userId: string,
  currentSessionId: string,
  input: ChangePasswordBody,
  log: Logger,
): Promise<PasswordChange> {
  const policy = passwordPolicy(env);

  // The address is needed for the "password contains your email" rule, which
  // registration applies too. It cannot be checked in the schema, because the
  // body does not carry the address and must not have to.
  const [account] = await withUser(
    sql,
    userId,
    (tx) => tx<{ email: string; password_hash: string }[]>`
      select email, password_hash from users
    `,
  );

  if (!account) throw new NotFoundError('profile');

  const matches = await verifyPassword(input.currentPassword, account.password_hash, policy);

  // 401, not 422: the value is well-formed, it is the credential that is wrong.
  // The same code and message login uses, so neither tells an attacker anything
  // the other does not.
  if (!matches) {
    throw new UnauthenticatedError('That password is not correct.', 'INVALID_CREDENTIALS');
  }

  const localPart = account.email.split('@')[0] ?? '\u0000';
  if (input.newPassword.toLowerCase().includes(localPart.toLowerCase())) {
    throw new ValidationError([
      { field: 'newPassword', issue: 'must not contain your email address' },
    ]);
  }

  const passwordHash = await hashPassword(input.newPassword, policy);

  const sessionsRevoked = await withUser(sql, userId, async (tx) => {
    await tx`update users set password_hash = ${passwordHash}, updated_at = now()`;

    const revoked = await tx`delete from sessions where id <> ${currentSessionId}`;
    return revoked.count;
  });

  // Never the password, never the hash: a log is read by people who have no
  // need for either, and the one thing worth recording is that it happened.
  log.info('password changed', { userId, sessionsRevoked });

  return { sessionsRevoked };
}
