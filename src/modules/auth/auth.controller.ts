import type { Request, Response } from 'express';
import { sendData, sendList, sendNoContent } from '../../lib/response';
import { clearSessionCookie, setSessionCookie, signSessionToken } from '../../lib/session-cookie';
import { requireUser } from '../../middleware/auth';
import {
  endSession,
  listSessions,
  login,
  register,
  requestPasswordReset,
  resetPassword,
  revokeSession,
  type SignedInUser,
} from './auth.service';
import type { ForgotPasswordBody, LoginBody, RegisterBody, ResetPasswordBody } from './auth.schema';

/**
 * The cookie is set here and nowhere else, so there is one place to look for
 * "how does a session reach the browser". The service hands back a raw token
 * and never touches the response.
 */
async function signIn(
  req: Request,
  res: Response,
  result: SignedInUser,
  status: number,
): Promise<void> {
  const value = await signSessionToken(result.token, req.ctx.env.sessionCookieSecret);
  setSessionCookie(res, value, result.expiresAt);

  req.ctx.userId = result.user.id;
  req.ctx.log.info(status === 201 ? 'registered' : 'signed in', { userId: result.user.id });

  // The body is the profile only -- PLAN section 7: no token in any response body.
  sendData(res, result.user, status);
}

export async function postRegister(req: Request, res: Response): Promise<void> {
  const body = req.valid.body as RegisterBody;

  const result = await req.ctx.withDb((sql) =>
    register(sql, req.ctx.env, body, { userAgent: req.header('user-agent') }),
  );

  await signIn(req, res, result, 201);
}

export async function postLogin(req: Request, res: Response): Promise<void> {
  const body = req.valid.body as LoginBody;

  const result = await req.ctx.withDb((sql) =>
    login(sql, req.ctx.env, body, { userAgent: req.header('user-agent') }, req.ctx.log),
  );

  await signIn(req, res, result, 200);
}

export async function postLogout(req: Request, res: Response): Promise<void> {
  const { user, sessionId } = requireUser(req);

  await req.ctx.withDb((sql) => endSession(sql, user.id, sessionId));

  clearSessionCookie(res);
  req.ctx.log.info('signed out', { userId: user.id });
  sendNoContent(res);
}

export async function getSessions(req: Request, res: Response): Promise<void> {
  const { user, sessionId } = requireUser(req);

  const sessions = await req.ctx.withDb((sql) => listSessions(sql, user.id, sessionId));

  // A device list is short and complete; `meta` still goes out, because
  // PLAN section 7 puts it on every list response.
  sendList(res, sessions, { page: 1, pageSize: sessions.length, total: sessions.length });
}

export async function deleteSession(req: Request, res: Response): Promise<void> {
  const { user, sessionId } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  await req.ctx.withDb((sql) => revokeSession(sql, user.id, id));

  // Signing out the device you are on is allowed, and is just a logout.
  if (id === sessionId) clearSessionCookie(res);

  req.ctx.log.info('session revoked', { userId: user.id, current: id === sessionId });
  sendNoContent(res);
}

export async function postForgotPassword(req: Request, res: Response): Promise<void> {
  const body = req.valid.body as ForgotPasswordBody;

  await req.ctx.withDb((sql) => requestPasswordReset(sql, req.ctx.env, body, req.ctx.log));

  // Identical whether or not the address has an account (PLAN section 4).
  sendData(res, {
    message: 'If that address has an account, a reset link is on its way.',
  });
}

export async function postResetPassword(req: Request, res: Response): Promise<void> {
  const body = req.valid.body as ResetPasswordBody;

  await req.ctx.withDb((sql) => resetPassword(sql, req.ctx.env, body, req.ctx.log));

  // Every session was deleted, including this one if the reset was asked for
  // from a signed-in browser. Clearing the cookie saves the UI a 401.
  clearSessionCookie(res);
  sendNoContent(res);
}
