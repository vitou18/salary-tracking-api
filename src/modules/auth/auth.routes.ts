import { Router, type Request } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { rateLimit } from '../../middleware/rate-limit';
import { requireAuth } from '../../middleware/auth';
import {
  deleteSession,
  getSessions,
  postForgotPassword,
  postLogin,
  postLogout,
  postRegister,
  postResetPassword,
} from './auth.controller';
import {
  forgotPasswordBodySchema,
  loginBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  sessionIdParamsSchema,
} from './auth.schema';

/**
 * PLAN 2.1. Two rate limits apply to the routes that take a password or an
 * email address, because they defend against different attacks:
 *
 *   - **by IP**, which stops one machine working through a password list;
 *   - **by email address**, which stops a botnet working through the same list
 *     against one account from thousands of addresses. The per-IP limit is no
 *     use against that, and it is the attack a credential-stuffing list is for.
 *
 * Both use `AUTH_RATE_LIMITER` (10 per minute). PLAN says "e.g. 10 tries per 15
 * minutes"; Workers Rate Limiting only accepts a 10- or 60-second period, so
 * this is the nearest it can express. Limiting both keys rather than widening
 * the window is what makes up the difference.
 *
 * The address-keyed limit runs after validation, so the key is the normalised
 * address rather than whatever arrived in the body.
 */
const limitByIp = rateLimit('AUTH_RATE_LIMITER');

const limitByEmail = rateLimit('AUTH_RATE_LIMITER', (req: Request) => {
  const body = req.valid.body as { email?: string } | undefined;
  // `email:` keeps these from colliding with the IP-keyed counters above.
  return `email:${body?.email ?? 'unknown'}`;
});

export const authRouter: Router = Router();

authRouter.post(
  '/auth/register',
  limitByIp,
  validate({ body: registerBodySchema }),
  limitByEmail,
  asyncRoute(postRegister),
);

authRouter.post(
  '/auth/login',
  limitByIp,
  validate({ body: loginBodySchema }),
  limitByEmail,
  asyncRoute(postLogin),
);

// No rate limit: it needs a valid session cookie, and someone who has one can
// already do more than sign themselves out.
authRouter.post('/auth/logout', requireAuth, asyncRoute(postLogout));

authRouter.get('/auth/sessions', requireAuth, asyncRoute(getSessions));

authRouter.delete(
  '/auth/sessions/:id',
  requireAuth,
  validate({ params: sessionIdParamsSchema }),
  asyncRoute(deleteSession),
);

authRouter.post(
  '/auth/forgot-password',
  limitByIp,
  validate({ body: forgotPasswordBodySchema }),
  limitByEmail,
  asyncRoute(postForgotPassword),
);

// By IP only: the body carries a token, not an address, and the token is
// 256 bits of randomness -- there is nothing to guess and no account to lock.
authRouter.post(
  '/auth/reset-password',
  limitByIp,
  validate({ body: resetPasswordBodySchema }),
  asyncRoute(postResetPassword),
);
