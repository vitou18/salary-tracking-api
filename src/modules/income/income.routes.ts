import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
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

/** PLAN M4. Every route needs a session; see `authed` for why not `use()`. */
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
