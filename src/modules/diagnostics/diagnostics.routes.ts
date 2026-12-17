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

diagnosticsRouter.use(developmentOnly);
diagnosticsRouter.get('/diagnostics/pbkdf2', asyncRoute(getPbkdf2Cost));
diagnosticsRouter.post('/diagnostics/test-email', asyncRoute(postTestEmail));
