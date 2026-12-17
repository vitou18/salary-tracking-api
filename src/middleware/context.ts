import type { NextFunction, Request, Response } from 'express';
import { env as workerEnv } from 'cloudflare:workers';
import { getEnv, type AppEnv, type Bindings } from '../config/env';
import { createLogger, type Logger } from '../lib/logger';
import { withConnection, type Sql } from '../lib/db';

/**
 * Per-request context: the validated env, a logger already carrying the request
 * id, and a scoped way to reach the database.
 *
 * Express runs inside the Worker through `httpServerHandler`, so the bindings
 * come from `cloudflare:workers` rather than being threaded through from
 * `fetch(request, env, ctx)`.
 */
export interface RequestContext {
  requestId: string;
  env: AppEnv;
  bindings: Bindings;
  log: Logger;
  /**
   * Opens a Postgres client, runs `fn`, and closes it before returning.
   * Nothing is opened for a request that never asks for the database.
   */
  withDb<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  /** Set by the auth middleware once the session is known. */
  userId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      ctx: RequestContext;
    }
  }
}

/**
 * `Bindings` in config/env.ts is the contract, not `Cloudflare.Env`.
 *
 * `wrangler types` builds `Cloudflare.Env` from wrangler.toml *and* from
 * whatever happens to be in the local `.dev.vars`, and it narrows every var to
 * a literal union of the values configured today. So its shape differs between
 * machines and changes whenever a var does, which is no basis for typing the
 * application. The cast is deliberate; `loadEnv` is what actually checks these
 * values, at runtime, where they come from.
 */
export function getBindings(): Bindings {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  return workerEnv as unknown as Bindings;
}

/**
 * Reuses a `cf-ray` id when the edge supplied one, so a line in Workers Logs
 * can be matched to a line in Cloudflare's own logs. Otherwise makes one.
 */
function resolveRequestId(req: Request): string {
  const supplied = req.header('cf-ray') ?? req.header('x-request-id');
  if (supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied)) return supplied;
  return crypto.randomUUID();
}

export function contextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const bindings = getBindings();
  const env = getEnv(bindings);
  const requestId = resolveRequestId(req);

  req.ctx = {
    requestId,
    env,
    bindings,
    log: createLogger(env.logLevel, {
      requestId,
      method: req.method,
      path: req.path,
    }),
    withDb: (fn) => withConnection(bindings.HYPERDRIVE.connectionString, fn),
  };

  // Let the UI and support quote one id back to us.
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();

  res.on('close', () => {
    req.ctx.log.info('request', {
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
      ...(req.ctx.userId ? { userId: req.ctx.userId } : {}),
    });
  });

  next();
}
