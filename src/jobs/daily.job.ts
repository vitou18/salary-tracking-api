import { getBindings } from '../middleware/context';
import { getEnv } from '../config/env';
import { closeClient, createClient, ping } from '../lib/db';
import { createLogger } from '../lib/logger';
import { describeError } from '../lib/errors';

/**
 * The daily Cron Trigger. Each step is independent: one failing must not stop
 * the others, so every result is reported rather than thrown.
 *
 * Filled in as the modules land:
 *  - M6: create recurring expenses due today (safe to run twice)
 *  - M11: delete expired sessions and used reset tokens
 */
export async function runDailyJobs(scheduledTime: number): Promise<void> {
  const bindings = getBindings();
  const env = getEnv(bindings);
  const log = createLogger(env.logLevel, {
    job: 'daily',
    scheduledAt: new Date(scheduledTime).toISOString(),
  });

  const sql = createClient(bindings.HYPERDRIVE.connectionString);

  try {
    // Keeps the free Supabase project from pausing after a week idle
    // (PLAN section 12).
    await ping(sql);
    log.info('daily job finished');
  } catch (error) {
    log.error('daily job failed', { error: describeError(error) });
  } finally {
    closeClient(sql);
  }
}
