import { Router, type RequestHandler } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { requireAuth } from '../../middleware/auth';
import {
  deleteMonth,
  getMonth,
  getMonthlyIncomes,
  getResolved,
  getSettings,
  putMonth,
  putSettings,
} from './income.controller';
import {
  monthParamsSchema,
  monthlyIncomesQuerySchema,
  putIncomeSettingsBodySchema,
  putMonthlyIncomeBodySchema,
} from './income.schema';

/**
 * PLAN M4. Every route here needs a session.
 *
 * **Not** `incomeRouter.use(requireAuth)`. This router is mounted without a
 * path prefix -- its three resources (`/income-settings`, `/monthly-incomes`,
 * `/income/{month}`) share none -- so a middleware added with `use()` would run
 * for *every* request under `/api/v1`, including ones no route matches. An
 * unknown path would then answer 401 instead of 404, and pay a session lookup
 * on the way there.
 *
 * `authed()` is the alternative to listing `requireAuth` by hand on each line,
 * which is how one eventually gets left off.
 */
function authed(...handlers: RequestHandler[]): RequestHandler[] {
  return [requireAuth, ...handlers];
}

export const incomeRouter: Router = Router();

incomeRouter.get('/income-settings', ...authed(asyncRoute(getSettings)));

incomeRouter.put(
  '/income-settings',
  ...authed(validate({ body: putIncomeSettingsBodySchema }), asyncRoute(putSettings)),
);

incomeRouter.get(
  '/monthly-incomes',
  ...authed(validate({ query: monthlyIncomesQuerySchema }), asyncRoute(getMonthlyIncomes)),
);

incomeRouter.get(
  '/monthly-incomes/:month',
  ...authed(validate({ params: monthParamsSchema }), asyncRoute(getMonth)),
);

incomeRouter.put(
  '/monthly-incomes/:month',
  ...authed(
    validate({ params: monthParamsSchema, body: putMonthlyIncomeBodySchema }),
    asyncRoute(putMonth),
  ),
);

incomeRouter.delete(
  '/monthly-incomes/:month',
  ...authed(validate({ params: monthParamsSchema }), asyncRoute(deleteMonth)),
);

// The formula itself: what a month's income works out to and where each figure
// came from. The dashboard uses the same service call, so the two cannot
// disagree (PLAN 4.1).
incomeRouter.get(
  '/income/:month',
  ...authed(validate({ params: monthParamsSchema }), asyncRoute(getResolved)),
);
