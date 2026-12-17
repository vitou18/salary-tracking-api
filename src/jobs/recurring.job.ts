import type { Sql } from '../lib/db';

/**
 * The two things the daily Cron Trigger does in the database (PLAN 6.1, M11).
 *
 * Both are single function calls on purpose. The work itself lives in
 * drizzle/migrations/0003 because it has to act across every account, and the
 * Worker connects as `salary_app`, which row-level security binds to one user
 * at a time -- with no `app.user_id` set it sees nothing at all. The job has no
 * user to be, so it cannot "list the accounts and loop"; a SECURITY DEFINER
 * function that takes no arguments and returns a count is the narrowest way to
 * give it the reach it needs.
 *
 * Which also means "safe to run twice" is not enforced here. It cannot be: the
 * trigger may fire twice, Cloudflare may retry, and `wrangler dev` lets anyone
 * fire it by hand. Each repeat is claimed by an UPDATE whose WHERE still
 * requires `last_run_month` to be behind the current month, so a second run
 * updates nothing and inserts nothing. See the migration's header comment.
 */

/** Creates this month's expense for every repeat that is due. Returns how many. */
export async function createDueRecurringExpenses(sql: Sql): Promise<number> {
  const [row] = await sql<{ created: number }[]>`
    select public.create_due_recurring_expenses() as created
  `;

  return row?.created ?? 0;
}

/** Deletes expired sessions and spent reset tokens. Returns how many rows went. */
export async function deleteExpiredAuthRows(sql: Sql): Promise<number> {
  const [row] = await sql<{ removed: number }[]>`
    select public.delete_expired_auth_rows() as removed
  `;

  return row?.removed ?? 0;
}
