import { Router, type RequestHandler } from 'express';
import { asyncRoute } from '../../middleware/validate';
import { ForbiddenError } from '../../lib/errors';
import { getPbkdf2Cost, postTestEmail } from './diagnostics.controller';

/**
 * Development-only probes for the two PLAN 0.3 measurements: what PBKDF2 costs
 * on the Workers runtime, and whether Nodemailer can open SMTP from it.
 *
 * Both are unauthenticated, and the mail one sends real mail, so the router
 * refuses to answer anywhere but `wrangler dev`. The guard is a runtime check
 * rather than a build flag so there is no way to deploy it live by accident.
 */
const developmentOnly: RequestHandler = (req, _res, next) => {
  if (req.ctx.env.environment !== 'development') {
    next(new ForbiddenError('Diagnostics are only available in development.'));
    return;
  }
  next();
};

export const diagnosticsRouter: Router = Router();

/**
 * Prepends the guard to a route, the way `authed()` does in middleware/auth.ts,
 * and for the same reason.
 *
 * **Not** `diagnosticsRouter.use(developmentOnly)`. This router is mounted with
 * no path prefix, so a middleware added with `use()` runs for every request
 * under `/api/v1` -- not just the two below. Outside development that turned
 * the whole API into one 403: login, every feature route, even an unknown path
 * that should have been a 404. It is invisible in development, because there
 * the guard calls `next()` either way, and the test suite ran only as
 * development. tests/environment.test.ts now runs the app as staging and would
 * catch it.
 */
function devOnly(...handlers: RequestHandler[]): RequestHandler[] {
  return [developmentOnly, ...handlers];
}

diagnosticsRouter.get('/diagnostics/pbkdf2', ...devOnly(asyncRoute(getPbkdf2Cost)));
diagnosticsRouter.post('/diagnostics/test-email', ...devOnly(asyncRoute(postTestEmail)));
