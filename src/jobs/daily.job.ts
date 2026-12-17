import { getBindings } from '../middleware/context';
import { getEnv } from '../config/env';
import { ping, withConnection } from '../lib/db';
import { createLogger } from '../lib/logger';
import { describeError } from '../lib/errors';
import { createDueRecurringExpenses, deleteExpiredAuthRows } from './recurring.job';

/**
 * The daily Cron Trigger.
 *
 * Each step is independent: one failing must not stop the others, so each is
 * run on its own and its outcome logged rather than thrown. A repeat that could
 * not be created today will be created tomorrow -- the due test is "has this
 * month run", not "did today's run succeed" -- and an expired session left
 * behind for a day is harmless, because `auth_find_session` checks `expires_at`
 * on every request regardless. Letting the first failure abort the rest would
 * turn one bad night into a week of them.
 *
 * One connection for all of it. The steps are three statements in total and the
 * job has no latency budget to speak of; opening a client per step would cost
 * more than it isolates.
 */
export async function runDailyJobs(scheduledTime: number): Promise<void> {
  const bindings = getBindings();
  const env = getEnv(bindings);
  const log = createLogger(env.logLevel, {
    job: 'daily',
    scheduledAt: new Date(scheduledTime).toISOString(),
  });

  const outcomes: Record<string, number | string> = {};

  try {
    await withConnection(bindings.HYPERDRIVE.connectionString, async (sql) => {
      // Keeps the free Supabase project from pausing after a week idle
      // (PLAN section 12).
      await ping(sql);

      // PLAN 6.1. Safe to run twice; see src/jobs/recurring.job.ts.
      try {
        outcomes.expensesCreated = await createDueRecurringExpenses(sql);
      } catch (error) {
        outcomes.expensesCreated = 'failed';
        log.error('creating due recurring expenses failed', { error: describeError(error) });
      }

      // PLAN M11.
      try {
        outcomes.authRowsRemoved = await deleteExpiredAuthRows(sql);
      } catch (error) {
        outcomes.authRowsRemoved = 'failed';
        log.error('sweeping expired auth rows failed', { error: describeError(error) });
      }
    });

    log.info('daily job finished', outcomes);
  } catch (error) {
    // Only a failure to connect reaches here; the steps handle their own.
    log.error('daily job failed', { error: describeError(error), ...outcomes });
  }
}
