import type { Request, Response } from 'express';
import { sendData } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import { getDashboard } from './dashboard.service';
import type { DashboardQuery } from './dashboard.schema';

export async function getOne(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { month } = req.valid.query as DashboardQuery;

  // The timezone comes from the profile the session already loaded, so "this
  // month" and "today" are the user's own without another query.
  const dashboard = await req.ctx.withDb((sql) => getDashboard(sql, user.id, user.timezone, month));

  sendData(res, dashboard);
}
