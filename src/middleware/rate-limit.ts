import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { RateLimitedError, describeError } from '../lib/errors';

/**
 * Workers Rate Limiting. The binding counts per key at the edge, so it costs
 * no database work and survives an isolate being recycled.
 *
 * `RATE_LIMITER` is the general limit; `AUTH_RATE_LIMITER` is the stricter one
 * on /auth routes (PLAN 2.1).
 */
export type LimiterName = 'RATE_LIMITER' | 'AUTH_RATE_LIMITER';

/**
 * The caller's IP as Cloudflare sees it. `cf-connecting-ip` is set by the edge
 * and cannot be spoofed by the client; `x-forwarded-for` can be, so it is only
 * a local-development fallback.
 */
export function clientIp(req: Request): string {
  return req.header('cf-connecting-ip') ?? req.socket.remoteAddress ?? 'unknown';
}

export function rateLimit(
  limiter: LimiterName,
  keyOf: (req: Request) => string = clientIp,
): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    const binding = req.ctx.bindings[limiter];

    // Not bound in tests or `wrangler dev --local`; the limit is an edge
    // feature, not a correctness guarantee, so carry on without it.
    if (!binding) {
      next();
      return;
    }

    const key = `${limiter}:${keyOf(req)}`;

    binding
      .limit({ key })
      .then(({ success }) => {
        if (success) {
          next();
          return;
        }
        req.ctx.log.warn('rate limited', { limiter });
        next(new RateLimitedError(60));
      })
      .catch((error: unknown) => {
        // Never fail a request because the limiter itself failed.
        req.ctx.log.error('rate limiter unavailable', { limiter, error: describeError(error) });
        next();
      });
  };
}
