import type { Request, Response } from 'express';
import { sendData, sendNoContent } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import { changePassword, updateProfile } from './profile.service';
import type { ChangePasswordBody, PatchMeBody } from './profile.schema';

/**
 * `GET /me` costs no database round trip.
 *
 * `requireAuth` has just read this row to resolve the session, so the profile
 * on the request is this request's own read, not a cached copy from an earlier
 * one. Querying again would be a second trip to Singapore for an answer already
 * in hand -- and a chance for the two to differ.
 */
export function getMe(req: Request, res: Response): void {
  const { user } = requireUser(req);
  sendData(res, user);
}

export async function patchMe(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as PatchMeBody;

  const updated = await req.ctx.withDb((sql) => updateProfile(sql, user.id, body));

  // The field names only, never the values: a full name is personal, and a log
  // is read by people with no need for it. Which fields changed is enough to
  // follow what happened.
  req.ctx.log.info('profile updated', { userId: user.id, fields: Object.keys(body) });

  sendData(res, updated);
}

export async function putPassword(req: Request, res: Response): Promise<void> {
  const { user, sessionId } = requireUser(req);
  const body = req.valid.body as ChangePasswordBody;

  await req.ctx.withDb((sql) =>
    changePassword(sql, req.ctx.env, user.id, sessionId, body, req.ctx.log),
  );

  // 204, and deliberately nothing in the body. There is no new state to report:
  // the profile has not changed, and the session that made the request still
  // works. How many other devices were signed out is in the log and visible at
  // GET /auth/sessions, which is the screen that question belongs to.
  sendNoContent(res);
}
