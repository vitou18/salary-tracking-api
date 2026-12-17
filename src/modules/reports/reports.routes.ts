import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import { getExport, getHistoryReport, getMonthly } from './reports.controller';
import { exportQuerySchema, historyQuerySchema, monthlyReportQuerySchema } from './reports.schema';

/** PLAN M8. Every route needs a session; see `authed` for why not `use()`. */
export const reportsRouter: Router = Router();

reportsRouter.get(
  '/reports/monthly',
  ...authed(validate({ query: monthlyReportQuerySchema }), asyncRoute(getMonthly)),
);

reportsRouter.get(
  '/reports/history',
  ...authed(validate({ query: historyQuerySchema }), asyncRoute(getHistoryReport)),
);

reportsRouter.get(
  '/reports/export',
  ...authed(validate({ query: exportQuerySchema }), asyncRoute(getExport)),
);
