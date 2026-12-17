import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { SESSION_COOKIE_NAME } from '../config/constants';
import { UnauthenticatedError } from '../lib/errors';
import { clearSessionCookie, readSessionToken } from '../lib/session-cookie';
import { resumeSession } from '../modules/auth/auth.service';
import type { UserResponse } from '../modules/auth/auth.schema';

/**
 * Turns the `st_session` cookie into a known user (PLAN 2.1).
 *
 * Three things have to be true before a request counts as signed in, and each
 * is cheaper than the one after it:
 *
 *   1. the cookie is there and carries this API's signature -- CPU only;
 *   2. the SHA-256 of its token matches a session row that has not expired --
 *      one `auth_find_session` call;
 *   3. that session's user still exists -- one select under `app.user_id`.
 *
 * Any failure is the same 401. Which of the three it was is not the caller's
 * business, and a cookie that has merely expired should not be distinguishable
 * from one that was invented.
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by `requireAuth`; absent on every public route. */
      user?: UserResponse;
      sessionId?: string;
    }
  }
}

/** A request that has been through `requireAuth`, for controllers to narrow to. */
export interface AuthenticatedRequest extends Request {
  user: UserResponse;
  sessionId: string;
}

/**
 * Narrows a request the auth middleware has already handled. It throws rather
 * than returning a boolean so a route wired up without `requireAuth` fails
 * loudly in development instead of reading as "signed out" in production.
 */
export function requireUser(req: Request): AuthenticatedRequest {
  if (!req.user || !req.sessionId) {
    throw new Error('requireUser() on a route that is not behind requireAuth');
  }
  return req as AuthenticatedRequest;
}

export const requireAuth: RequestHandler = (req, res, next) => {
  authenticate(req, res)
    .then((ok) => {
      if (!ok) {
        // The cookie is gone or useless either way, so stop the browser sending
        // it again. Without this, every later request pays a database lookup to
        // reach the same 401.
        clearSessionCookie(res);
        next(
          new UnauthenticatedError(
            'Your session has ended. Please sign in again.',
            'SESSION_EXPIRED',
          ),
        );
        return;
      }
      next();
    })
    .catch(next);
};

async function authenticate(req: Request, _res: Response): Promise<boolean> {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const token = await readSessionToken(
    cookies?.[SESSION_COOKIE_NAME],
    req.ctx.env.sessionCookieSecret,
  );

  if (!token) return false;

  const session = await req.ctx.withDb((sql) => resumeSession(sql, token));
  if (!session) return false;

  req.user = session.user;
  req.sessionId = session.sessionId;
  // So every log line for the rest of the request carries the user id.
  req.ctx.userId = session.user.id;

  return true;
}

/**
 * Prepends `requireAuth` to a route's handlers.
 *
 * **Not** `router.use(requireAuth)`. A feature router is mounted without a path
 * prefix -- `/categories`, `/income-settings` and `/expenses` share none -- so a
 * middleware added with `use()` runs for *every* request under `/api/v1`,
 * including ones no route matches. An unknown path would then answer 401
 * instead of 404, and pay a session lookup on the way there. (That regression
 * happened once; tests/app.test.ts caught it.)
 *
 * This is the alternative to writing `requireAuth` by hand on each line, which
 * is how one eventually gets left off.
 */
export function authed(...handlers: RequestHandler[]): RequestHandler[] {
  return [requireAuth, ...handlers];
}

/**
 * For routes that behave differently when signed in but do not demand it.
 * Nothing in M2 needs it; `/health` and the docs are plainly public, and
 * everything else is plainly private. Kept because the alternative -- reaching
 * for `requireAuth` and catching the 401 -- is how optional auth usually goes
 * wrong.
 */
export const attachUser: RequestHandler = (req, res, next: NextFunction) => {
  authenticate(req, res)
    .then(() => next())
    .catch(next);
};
