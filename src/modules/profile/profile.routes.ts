import { Router, type Request } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed, requireUser } from '../../middleware/auth';
import { rateLimit } from '../../middleware/rate-limit';
import { getMe, patchMe, putPassword } from './profile.controller';
import { changePasswordBodySchema, patchMeBodySchema } from './profile.schema';

/**
 * PLAN M10. Every route needs a session; see `authed` for why not `use()`.
 *
 * **The password route is rate limited, even behind a session.** A valid
 * session is not a licence to guess the current password: someone holding a
 * borrowed laptop or a stolen cookie can already read the account, and this is
 * the one endpoint that would let them trade that for a permanent credential of
 * their own. Keyed by user id rather than by IP, because the account is what is
 * under attack and an attacker with a session can change address far more
 * easily than they can change which account they hold.
 *
 * The key is taken after `requireAuth`, so it is the authenticated id and not
 * anything the request chose.
 */
const limitByUser = rateLimit('AUTH_RATE_LIMITER', (req: Request) => {
  const { user } = requireUser(req);
  return `password-change:${user.id}`;
});

export const profileRouter: Router = Router();

profileRouter.get('/me', ...authed(getMe));

profileRouter.patch('/me', ...authed(validate({ body: patchMeBodySchema }), asyncRoute(patchMe)));

profileRouter.put(
  '/me/password',
  ...authed(limitByUser, validate({ body: changePasswordBodySchema }), asyncRoute(putPassword)),
);
