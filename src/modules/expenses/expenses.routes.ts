import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import {
  getExpenses,
  getOne,
  patchExpense,
  postExpense,
  removeExpense,
} from './expenses.controller';
import {
  createExpenseBodySchema,
  expenseIdParamsSchema,
  expensesQuerySchema,
  updateExpenseBodySchema,
} from './expenses.schema';

/** PLAN M6. Every route needs a session; see `authed` for why not `use()`. */
export const expensesRouter: Router = Router();

expensesRouter.get(
  '/expenses',
  ...authed(validate({ query: expensesQuerySchema }), asyncRoute(getExpenses)),
);

expensesRouter.post(
  '/expenses',
  ...authed(validate({ body: createExpenseBodySchema }), asyncRoute(postExpense)),
);

expensesRouter.get(
  '/expenses/:id',
  ...authed(validate({ params: expenseIdParamsSchema }), asyncRoute(getOne)),
);

expensesRouter.patch(
  '/expenses/:id',
  ...authed(
    validate({ params: expenseIdParamsSchema, body: updateExpenseBodySchema }),
    asyncRoute(patchExpense),
  ),
);

expensesRouter.delete(
  '/expenses/:id',
  ...authed(validate({ params: expenseIdParamsSchema }), asyncRoute(removeExpense)),
);
