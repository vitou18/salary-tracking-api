import type { Request, Response } from 'express';
import { sendData } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import { withUser } from '../../lib/db';
import {
  getAlertSettings,
  getCurrentAlerts,
  putAlertSettings,
  toAlertSettingsResponse,
} from './alerts.service';
import type { CurrentAlertsQuery, PutAlertSettingsBody } from './alerts.schema';

export async function getSettings(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);

  const settings = await req.ctx.withDb((sql) =>
    withUser(sql, user.id, (tx) => getAlertSettings(tx)),
  );

  sendData(res, toAlertSettingsResponse(settings));
}

export async function putSettings(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as PutAlertSettingsBody;

  const settings = await req.ctx.withDb((sql) => putAlertSettings(sql, user.id, body));

  // The figures are somebody's money and the mode changes what the daily limit
  // means, so the change is worth a line. The amounts are not logged: what
  // someone budgets is their business, and a log is read by people who have no
  // need for it.
  req.ctx.log.info('alert settings updated', {
    userId: user.id,
    dailyLimitMode: settings.dailyLimitMode,
    monthlyThresholdPct: settings.monthlyThresholdPct,
    notifyDailyOver: settings.notifyDailyOver,
    notifyCategoryOver: settings.notifyCategoryOver,
  });

  sendData(res, toAlertSettingsResponse(settings));
}

export async function getCurrent(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { month } = req.valid.query as CurrentAlertsQuery;

  sendData(
    res,
    await req.ctx.withDb((sql) => getCurrentAlerts(sql, user.id, user.timezone, month)),
  );
}
