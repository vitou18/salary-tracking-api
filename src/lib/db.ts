import postgres from 'postgres';
import { ServiceUnavailableError } from './errors';

export type Sql = postgres.Sql<Record<string, never>>;
export type Tx = postgres.TransactionSql<Record<string, never>>;

/**
 * One Postgres client per request, opened and closed inside it.
 *
 * Two constraints shape this:
 *
 * 1. Workers will not let one request use an I/O object another request opened
 *    ("Cannot perform I/O on behalf of a different request"), so the client
 *    cannot be cached across requests. Hyperdrive keeps a warm pool in front of
 *    Supabase, so opening one per request is cheap.
 * 2. The client has to be closed *before* the request finishes. If the socket
 *    is still open when Workers tears the request down, postgres.js's Workers
 *    polyfill sees its reader cancelled and emits 'error' on a socket whose
 *    listeners are already gone, which surfaces as an unhandled rejection.
 *    Closing in `res.on('close')` or in `waitUntil` is too late.
 *
 * `withConnection` is therefore the only way to get a client: it owns the whole
 * lifecycle, and `finally` runs while the request is still alive.
 */
export function createClient(connectionString: string): Sql {
  return postgres(connectionString, {
    // Hyperdrive pools for us; a handful of sockets per isolate is plenty.
    max: 5,
    // Skip the type-introspection round trip at connect time.
    fetch_types: false,
    // The Supabase pooler does not keep prepared statements across checkouts.
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
    // Never let the driver print connection details.
    onnotice: () => {},
  });
}

export async function withConnection<T>(
  connectionString: string,
  fn: (sql: Sql) => Promise<T>,
): Promise<T> {
  const sql = createClient(connectionString);

  try {
    return await fn(sql);
  } finally {
    // Awaited, not fired and forgotten -- see point 2 above. A failure here
    // says nothing useful: the request is over either way.
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

/**
 * Runs `fn` in one transaction with `app.user_id` set, so every row-level
 * security policy (`user_id = current_setting('app.user_id')::uuid`) matches
 * this user and nobody else.
 *
 * PLAN section 11: every service call goes through this. A query run outside it
 * sees no rows at all, which is the point -- a forgotten `where user_id = ...`
 * cannot leak another account's data.
 *
 * `set_config(..., true)` is transaction-local, so the setting is gone before
 * Hyperdrive hands the connection to the next request. The value is bound as a
 * parameter rather than interpolated into `SET LOCAL`, which takes no
 * parameters and would mean building SQL from a string.
 */
export async function withUser<T>(
  sql: Sql,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`select set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  });
}

/**
 * The same, but every statement inside sees **one** snapshot of the database.
 *
 * For a read that spans several statements and has to add up. The default
 * isolation level is READ COMMITTED, where each statement takes a *fresh*
 * snapshot -- so a dashboard asking for totals, then today's items, then the
 * recent ones can land either side of an expense logged in between, and report
 * a `spent` that does not match the list under it. Nobody would ever reproduce
 * that bug on purpose, and a user would just see figures that do not agree.
 *
 * REPEATABLE READ fixes it for the price of nothing here: a read-only
 * transaction cannot raise a serialization failure at this level (only writes
 * conflict), so there is no retry to write and no error to handle. READ ONLY is
 * declared as well, so a write accidentally added to one of these is refused by
 * Postgres rather than silently working.
 *
 * `SET LOCAL` is permitted in a read-only transaction, so `app.user_id` is still
 * set the same way.
 */
export async function withUserSnapshot<T>(
  sql: Sql,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  // postgres.js appends this to BEGIN, which is the only place these can go --
  // `SET TRANSACTION ISOLATION LEVEL` has to precede every other statement, and
  // `set_config` below would already be too late.
  return sql.begin('isolation level repeatable read read only', async (tx) => {
    await tx`select set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  });
}

/**
 * For the few statements that must run before a user is known: login, register,
 * password reset and the health check. Those tables are reachable without
 * `app.user_id` by design; everything user-owned is not.
 */
export async function withoutUser<T>(sql: Sql, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => fn(tx));
}

/** `select 1`, for `GET /health`. */
export async function ping(sql: Sql): Promise<void> {
  try {
    await sql`select 1 as ok`;
  } catch (cause) {
    throw new ServiceUnavailableError('The database is unreachable.', cause);
  }
}
