import type { Request, Response } from 'express';
import { sendData, sendList, sendNoContent } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import {
  createRecurring,
  deleteRecurring,
  getRecurring,
  listRecurring,
  updateRecurring,
} from './recurring.service';
import type { CreateRecurringBody, RecurringQuery, UpdateRecurringBody } from './recurring.schema';

export async function getAll(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const query = req.valid.query as RecurringQuery;

  const repeats = await req.ctx.withDb((sql) => listRecurring(sql, user.id, query));

  // Unpaginated: a person has a handful of repeats, not hundreds, and a pager
  // over six rows is noise. The envelope still carries `meta` so the shape
  // matches every other list (PLAN section 7).
  sendList(res, repeats, { page: 1, pageSize: repeats.length, total: repeats.length });
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  sendData(res, await req.ctx.withDb((sql) => getRecurring(sql, user.id, id)));
}

export async function postRecurring(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as CreateRecurringBody;

  const repeat = await req.ctx.withDb((sql) => createRecurring(sql, user.id, body));

  req.ctx.log.info('repeat created', {
    userId: user.id,
    recurringId: repeat.id,
    dayOfMonth: repeat.dayOfMonth,
    nextRunOn: repeat.nextRunOn,
  });

  sendData(res, repeat, 201);
}

export async function patchRecurring(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };
  const body = req.valid.body as UpdateRecurringBody;

  const repeat = await req.ctx.withDb((sql) => updateRecurring(sql, user.id, id, body));

  req.ctx.log.info('repeat updated', {
    userId: user.id,
    recurringId: id,
    fields: Object.keys(body),
  });

  sendData(res, repeat);
}

export async function removeRecurring(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  await req.ctx.withDb((sql) => deleteRecurring(sql, user.id, id));

  req.ctx.log.info('repeat removed', { userId: user.id, recurringId: id });

  sendNoContent(res);
}
