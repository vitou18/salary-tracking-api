import type { Request, Response } from 'express';
import { sendData, sendList, sendNoContent } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import { currentYearIn, parseMonth } from '../../lib/dates';
import { BadRequestError } from '../../lib/errors';
import {
  deleteMonthlyIncome,
  getIncomeSettings,
  getMonthlyIncome,
  listMonthlyIncomes,
  putIncomeSettings,
  putMonthlyIncome,
  resolveIncomeForMonth,
} from './income.service';
import type { PutIncomeSettingsBody, PutMonthlyIncomeBody } from './income.schema';

/**
 * The month in the path has already been checked by `monthParamsSchema`, so a
 * failure here would mean the schema and this disagree -- which is a bug in us,
 * not in the request.
 */
function monthFromParams(req: Request): ReturnType<typeof parseMonth> & object {
  const { month } = req.valid.params as { month: string };
  const parsed = parseMonth(month);
  if (!parsed) throw new BadRequestError('That is not a month.');
  return parsed;
}

export async function getSettings(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  sendData(res, await req.ctx.withDb((sql) => getIncomeSettings(sql, user.id)));
}

export async function putSettings(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as PutIncomeSettingsBody;

  const settings = await req.ctx.withDb((sql) => putIncomeSettings(sql, user.id, body));

  req.ctx.log.info('income settings updated', {
    userId: user.id,
    mode: settings.mode,
    currencies: settings.defaults.map((entry) => entry.currency),
  });

  sendData(res, settings);
}

export async function getMonthlyIncomes(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { year } = req.valid.query as { year?: number };

  // No year given means "the year I am in", worked out in the user's own
  // timezone -- on 1 January the server and the user can be in different years.
  const resolved = year ?? currentYearIn(user.timezone);

  const months = await req.ctx.withDb((sql) => listMonthlyIncomes(sql, user.id, resolved));

  sendList(res, months, { page: 1, pageSize: months.length, total: months.length });
}

export async function getMonth(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const month = monthFromParams(req);

  sendData(res, await req.ctx.withDb((sql) => getMonthlyIncome(sql, user.id, month)));
}

export async function putMonth(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const month = monthFromParams(req);
  const body = req.valid.body as PutMonthlyIncomeBody;

  const saved = await req.ctx.withDb((sql) => putMonthlyIncome(sql, user.id, month, body));

  req.ctx.log.info('monthly income set', { userId: user.id, month: month.month });

  // 200, not 201: the month always existed as a concept, and PUT to the same
  // path twice is the same resource either way.
  sendData(res, saved);
}

export async function deleteMonth(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const month = monthFromParams(req);

  await req.ctx.withDb((sql) => deleteMonthlyIncome(sql, user.id, month));

  req.ctx.log.info('monthly income cleared', { userId: user.id, month: month.month });
  sendNoContent(res);
}

export async function getResolved(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const month = monthFromParams(req);

  sendData(res, await req.ctx.withDb((sql) => resolveIncomeForMonth(sql, user.id, month)));
}
