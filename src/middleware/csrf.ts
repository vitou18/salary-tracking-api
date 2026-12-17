import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE } from '../config/constants';
import { ForbiddenError } from '../lib/errors';

/**
 * CSRF protection for every request that changes data (PLAN 2.1).
 *
 * The session lives in a cookie, so a form on another site could otherwise
 * make the browser send it. Two checks stop that, and they work for different
 * reasons:
 *
 * **The `X-Requested-With: salary-tracking` header.** A custom header cannot be
 * set on a cross-origin request without a CORS preflight, and this API's
 * preflight only succeeds for the origins in `APP_ORIGIN`. A form post, an
 * image, a redirect -- none of them can carry it. This is the check that does
 * the work.
 *
 * **The `Origin` header.** Browsers send it on every state-changing request,
 * and it says which site the request came from, which the cookie cannot. It is
 * only enforced when present: a non-browser client (curl, a mobile app, the
 * `.http` files handed to the UI team) sends no `Origin`, and refusing those
 * would make the API unusable outside a browser while adding nothing -- such a
 * client is not a confused deputy, because nobody else can make it send the
 * cookie.
 *
 * `SameSite=Strict` on the cookie itself is a third layer, and on current
 * browsers the strongest of the three. It is not relied on here, because it is
 * the one an older browser silently does not honour.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function csrfGuard(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    if (req.header(CSRF_HEADER_NAME) !== CSRF_HEADER_VALUE) {
      req.ctx.log.warn('csrf: missing or wrong header', { method: req.method });
      next(
        new ForbiddenError(
          `This request must send the ${CSRF_HEADER_NAME}: ${CSRF_HEADER_VALUE} header.`,
          'CSRF_FAILED',
        ),
      );
      return;
    }

    const origin = req.header('origin');
    if (origin !== undefined && !req.ctx.env.appOrigins.includes(origin)) {
      // Logged, not echoed: repeating the origin in the body would let one site
      // use this API to render text it chose.
      req.ctx.log.warn('csrf: origin not allowed', { method: req.method, origin });
      next(
        new ForbiddenError('This request came from an origin that is not allowed.', 'CSRF_FAILED'),
      );
      return;
    }

    next();
  };
}
