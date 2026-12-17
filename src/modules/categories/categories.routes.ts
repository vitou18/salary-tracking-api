import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import {
  getCategories,
  getOne,
  patchCategory,
  postCategory,
  removeCategory,
} from './categories.controller';
import {
  categoriesQuerySchema,
  categoryIdParamsSchema,
  createCategoryBodySchema,
  updateCategoryBodySchema,
} from './categories.schema';

/** PLAN M5. Every route needs a session; see `authed` for why not `use()`. */
export const categoriesRouter: Router = Router();

categoriesRouter.get(
  '/categories',
  ...authed(validate({ query: categoriesQuerySchema }), asyncRoute(getCategories)),
);

categoriesRouter.post(
  '/categories',
  ...authed(validate({ body: createCategoryBodySchema }), asyncRoute(postCategory)),
);

categoriesRouter.get(
  '/categories/:id',
  ...authed(validate({ params: categoryIdParamsSchema }), asyncRoute(getOne)),
);

categoriesRouter.patch(
  '/categories/:id',
  ...authed(
    validate({ params: categoryIdParamsSchema, body: updateCategoryBodySchema }),
    asyncRoute(patchCategory),
  ),
);

categoriesRouter.delete(
  '/categories/:id',
  ...authed(validate({ params: categoryIdParamsSchema }), asyncRoute(removeCategory)),
);
