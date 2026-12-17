import { Router } from 'express';
import { asyncRoute, validate } from '../../middleware/validate';
import { authed } from '../../middleware/auth';
import {
  getAll,
  getOne,
  patchRecurring,
  postRecurring,
  removeRecurring,
} from './recurring.controller';
import {
  createRecurringBodySchema,
  recurringIdParamsSchema,
  recurringQuerySchema,
  updateRecurringBodySchema,
} from './recurring.schema';

/** PLAN M6. Every route needs a session; see `authed` for why not `use()`. */
export const recurringRouter: Router = Router();

recurringRouter.get(
  '/recurring-expenses',
  ...authed(validate({ query: recurringQuerySchema }), asyncRoute(getAll)),
);

recurringRouter.post(
  '/recurring-expenses',
  ...authed(validate({ body: createRecurringBodySchema }), asyncRoute(postRecurring)),
);

// Not in PLAN section 7's table, which lists only the collection and the two
// writes. Added because PATCH and DELETE both need an id the UI must already
// hold, and a UI that can edit a repeat should be able to re-read one after a
// 409 or a failed save without refetching the whole list.
recurringRouter.get(
  '/recurring-expenses/:id',
  ...authed(validate({ params: recurringIdParamsSchema }), asyncRoute(getOne)),
);

recurringRouter.patch(
  '/recurring-expenses/:id',
  ...authed(
    validate({ params: recurringIdParamsSchema, body: updateRecurringBodySchema }),
    asyncRoute(patchRecurring),
  ),
);

recurringRouter.delete(
  '/recurring-expenses/:id',
  ...authed(validate({ params: recurringIdParamsSchema }), asyncRoute(removeRecurring)),
);
