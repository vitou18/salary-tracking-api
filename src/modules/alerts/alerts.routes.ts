import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import { getCurrent, getSettings, putSettings } from './alerts.controller';
import { currentAlertsQuerySchema, putAlertSettingsBodySchema } from './alerts.schema';

/** PLAN M9. Every route needs a session; see `authed` for why not `use()`. */
export const alertsRouter: Router = Router();

alertsRouter.get('/alert-settings', ...authed(asyncRoute(getSettings)));

alertsRouter.put(
  '/alert-settings',
  ...authed(validate({ body: putAlertSettingsBodySchema }), asyncRoute(putSettings)),
);

alertsRouter.get(
  '/alerts/current',
  ...authed(validate({ query: currentAlertsQuerySchema }), asyncRoute(getCurrent)),
);
