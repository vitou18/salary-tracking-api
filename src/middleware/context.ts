import type { NextFunction, Request, Response } from 'express';
import { env as workerEnv } from 'cloudflare:workers';
import { getEnv, type AppEnv, type Bindings } from '../config/env';
import { createLogger, type Logger } from '../lib/logger';
import { closeClient, createClient, type Sql } from '../lib/db';

/**
 * Per-request context: the validated env, a logger already carrying the request
 * id, and a lazily opened database client.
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
  /** Opens the client on first use; nothing is opened for a cached 304. */
  db(): Sql;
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
 * Reuses a `cf-ray`-style id when the edge supplied one, so a line in Workers
 * Logs can be matched to a line in Cloudflare's own logs. Otherwise makes one.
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

  let sql: Sql | undefined;

  req.ctx = {
    requestId,
    env,
    bindings,
    log: createLogger(env.logLevel, {
      requestId,
      method: req.method,
      path: req.path,
    }),
    db: () => (sql ??= createClient(bindings.HYPERDRIVE.connectionString)),
  };

  // Let the UI and support quote one id back to us.
  res.setHeader('X-Request-Id', requestId);

  const startedAt = Date.now();

  res.on('close', () => {
    if (sql) closeClient(sql);

    req.ctx.log.info('request', {
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
      ...(req.ctx.userId ? { userId: req.ctx.userId } : {}),
    });
  });

  next();
}
