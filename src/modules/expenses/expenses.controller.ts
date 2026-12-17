import type { Request, Response } from 'express';
import { sendData, sendList, sendNoContent } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import {
  createExpense,
  deleteExpense,
  getExpense,
  listExpenses,
  updateExpense,
} from './expenses.service';
import type { CreateExpenseBody, ExpensesQuery, UpdateExpenseBody } from './expenses.schema';

export async function getExpenses(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const query = req.valid.query as ExpensesQuery;

  const { expenses, total } = await req.ctx.withDb((sql) => listExpenses(sql, user.id, query));

  sendList(res, expenses, { page: query.page, pageSize: query.pageSize, total });
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  sendData(res, await req.ctx.withDb((sql) => getExpense(sql, user.id, id)));
}

export async function postExpense(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as CreateExpenseBody;

  const expense = await req.ctx.withDb((sql) => createExpense(sql, user.id, body));

  // The amount is deliberately absent from the log line. A request id ties it
  // to the row if anyone needs the figure, and logs are the wrong place to
  // accumulate somebody's spending.
  req.ctx.log.info('expense created', {
    userId: user.id,
    expenseId: expense.id,
    currency: expense.currency,
  });

  sendData(res, expense, 201);
}

export async function patchExpense(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };
  const body = req.valid.body as UpdateExpenseBody;

  const expense = await req.ctx.withDb((sql) => updateExpense(sql, user.id, id, body));

  req.ctx.log.info('expense updated', {
    userId: user.id,
    expenseId: id,
    fields: Object.keys(body),
  });

  sendData(res, expense);
}

export async function removeExpense(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  await req.ctx.withDb((sql) => deleteExpense(sql, user.id, id));

  req.ctx.log.info('expense removed', { userId: user.id, expenseId: id });

  // 204, unlike DELETE /categories/{id}: an expense is always removed outright,
  // so there is no outcome to report.
  sendNoContent(res);
}
