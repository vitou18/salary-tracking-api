import type { Request, Response } from 'express';
import { sendData, sendList } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import {
  createCategory,
  deleteCategory,
  getCategory,
  listCategories,
  reorderCategories,
  updateCategory,
} from './categories.service';
import type {
  CreateCategoryBody,
  ReorderCategoriesBody,
  UpdateCategoryBody,
} from './categories.schema';

export async function getCategories(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { includeArchived } = req.valid.query as { includeArchived: boolean };

  const categories = await req.ctx.withDb((sql) =>
    listCategories(sql, user.id, { includeArchived }),
  );

  sendList(res, categories, { page: 1, pageSize: categories.length, total: categories.length });
}

export async function getOne(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  sendData(res, await req.ctx.withDb((sql) => getCategory(sql, user.id, id)));
}

export async function postCategory(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const body = req.valid.body as CreateCategoryBody;

  const category = await req.ctx.withDb((sql) => createCategory(sql, user.id, body));

  req.ctx.log.info('category created', { userId: user.id, categoryId: category.id });
  sendData(res, category, 201);
}

export async function putCategoryOrder(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { ids } = req.valid.body as ReorderCategoriesBody;

  const categories = await req.ctx.withDb((sql) => reorderCategories(sql, user.id, ids));

  req.ctx.log.info('categories reordered', { userId: user.id, count: ids.length });

  // The whole list, archived included, because the request renumbered rows the
  // caller did not name -- see reorderCategoriesBodySchema. The UI replaces its
  // state with this rather than guessing what moved.
  sendList(res, categories, { page: 1, pageSize: categories.length, total: categories.length });
}

export async function patchCategory(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };
  const body = req.valid.body as UpdateCategoryBody;

  const category = await req.ctx.withDb((sql) => updateCategory(sql, user.id, id, body));

  req.ctx.log.info('category updated', {
    userId: user.id,
    categoryId: id,
    fields: Object.keys(body),
  });

  sendData(res, category);
}

export async function removeCategory(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { id } = req.valid.params as { id: string };

  const result = await req.ctx.withDb((sql) => deleteCategory(sql, user.id, id));

  req.ctx.log.info('category removed', {
    userId: user.id,
    categoryId: id,
    outcome: result.outcome,
  });

  // 200 with the outcome rather than 204: the UI has to say which happened,
  // and "archived, 6 items still use it" is a different message from "deleted".
  sendData(res, result);
}
