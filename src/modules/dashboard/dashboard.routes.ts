import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import { getOne } from './dashboard.controller';
import { dashboardQuerySchema } from './dashboard.schema';

/** PLAN M7. Every route needs a session; see `authed` for why not `use()`. */
export const dashboardRouter: Router = Router();

dashboardRouter.get(
  '/dashboard',
  ...authed(validate({ query: dashboardQuerySchema }), asyncRoute(getOne)),
);
