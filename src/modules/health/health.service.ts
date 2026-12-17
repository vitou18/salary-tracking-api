import { ping, type Sql } from '../../lib/db';
import { describeError } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { HealthResponse } from './health.schema';

export async function checkHealth(
  sql: Sql,
  environment: HealthResponse['environment'],
  log: Logger,
): Promise<HealthResponse> {
  const startedAt = Date.now();
  let database: HealthResponse['database'] = 'ok';

  try {
    await ping(sql);
  } catch (error) {
    database = 'error';
    log.error('health check: database unreachable', { error: describeError(error) });
  }

  return {
    status: database === 'ok' ? 'ok' : 'degraded',
    database,
    environment,
    databaseLatencyMs: Date.now() - startedAt,
    time: new Date().toISOString(),
  };
}
