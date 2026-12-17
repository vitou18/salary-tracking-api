import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser } from '../src/lib/db';
import { Accounts, call, connect, data, hasDatabase, type Registered } from './helpers/api';
import type {
  CategoryResponse,
  DeleteCategoryResponse,
} from '../src/modules/categories/categories.schema';

/**
 * PLAN 5.3: "duplicate name refused; deleting a used category keeps old reports
 * correct."
 *
 * The second of those is the one that matters. A category is the label on every
 * past report, so removing one that has been used must not change what those
 * reports say -- which is why the API archives instead of deleting, and why the
 * test below checks `monthly_summary` after the archive rather than just
 * checking a flag on the row.
 */

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('categories', () => {
  let user: Registered;

  beforeAll(async () => {
    user = await accounts.register('categories');
  });

  afterAll(async () => {
    await accounts.cleanUp();
  });

  const get = (path: string): Promise<Response> => call(path, { cookie: user.cookie });

  const post = (path: string, body: unknown): Promise<Response> =>
    call(path, { method: 'POST', body, cookie: user.cookie });

  const patch = (path: string, body: unknown): Promise<Response> =>
    call(path, { method: 'PATCH', body, cookie: user.cookie });

  const remove = (path: string): Promise<Response> =>
    call(path, { method: 'DELETE', cookie: user.cookie });

  const list = async (query = ''): Promise<CategoryResponse[]> => {
    const response = await get(`/categories${query}`);
    const body = await response.json<{ data: CategoryResponse[] }>();
    return body.data;
  };

  describe('the six that come with the account', () => {
    it('are there from register, in order, with no budgets', async () => {
      const categories = await list();

      expect(categories.map((category) => category.name)).toEqual([
        'Food',
        'Transport',
        'Housing',
        'Utilities',
        'Health',
        'Other',
      ]);

      expect(categories.every((category) => category.budget === null)).toBe(true);
      expect(categories.every((category) => !category.archived)).toBe(true);
      expect(categories.every((category) => category.expenseCount === 0)).toBe(true);
      // Lower case, because `categories_color_format` only allows that.
      expect(categories[0]?.color).toBe('#ef4444');
    });
  });

  describe('creating', () => {
    it('adds one at the end of the list, with a budget in its own currency', async () => {
      const created = await data<CategoryResponse>(
        await post('/categories', {
          name: 'Groceries',
          color: '#14b8a6',
          budget: { currency: 'KHR', amount: '400000' },
        }),
      );

      expect(created.name).toBe('Groceries');
      // KHR without decimals, as riel is written.
      expect(created.budget).toEqual({ currency: 'KHR', amount: '400000' });
      expect(created.sortOrder).toBe(7);
      expect(created.archived).toBe(false);
    });

    it('refuses a duplicate name, whatever the case', async () => {
      for (const name of ['Groceries', 'groceries', 'GROCERIES', '  Groceries  ']) {
        const response = await post('/categories', { name, color: '#ef4444' });

        expect(response.status, name).toBe(409);
        const body = await response.json<{
          error: { code: string; details: { field: string }[] };
        }>();
        expect(body.error.code).toBe('CONFLICT');
        expect(body.error.details[0]?.field).toBe('name');
      }
    });

    it('refuses a colour that is not in the palette', async () => {
      const response = await post('/categories', { name: 'Puce', color: '#123456' });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('must be one of');
    });

    it('accepts a palette colour in upper case and stores it lower', async () => {
      const created = await data<CategoryResponse>(
        await post('/categories', { name: 'Gifts', color: '#EC4899' }),
      );

      expect(created.color).toBe('#ec4899');
      await remove(`/categories/${created.id}`);
    });

    it('refuses a budget of zero, because that is what null means', async () => {
      const response = await post('/categories', {
        name: 'Nothing',
        color: '#ef4444',
        budget: { currency: 'USD', amount: '0' },
      });

      expect(response.status).toBe(422);
    });

    it('refuses a fraction of a riel in a budget', async () => {
      const response = await post('/categories', {
        name: 'Riel budget',
        color: '#ef4444',
        budget: { currency: 'KHR', amount: '1000.50' },
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toBe('must be a whole number of riel');
    });
  });

  describe('updating', () => {
    let id: string;

    beforeAll(async () => {
      const created = await data<CategoryResponse>(
        await post('/categories', { name: 'Hobbies', color: '#6366f1' }),
      );
      id = created.id;
    });

    it('changes only the fields given', async () => {
      const updated = await data<CategoryResponse>(
        await patch(`/categories/${id}`, { budget: { currency: 'USD', amount: '50' } }),
      );

      expect(updated.name).toBe('Hobbies');
      expect(updated.color).toBe('#6366f1');
      expect(updated.budget).toEqual({ currency: 'USD', amount: '50.00' });
    });

    it('clears the budget with null', async () => {
      const updated = await data<CategoryResponse>(
        await patch(`/categories/${id}`, { budget: null }),
      );

      expect(updated.budget).toBeNull();
    });

    it('renames and recolours', async () => {
      const updated = await data<CategoryResponse>(
        await patch(`/categories/${id}`, { name: 'Leisure', color: '#84cc16', sortOrder: 2 }),
      );

      expect(updated).toMatchObject({ name: 'Leisure', color: '#84cc16', sortOrder: 2 });
    });

    it('refuses a rename onto another category’s name', async () => {
      const response = await patch(`/categories/${id}`, { name: 'Food' });

      expect(response.status).toBe(409);
    });

    it('refuses an empty body', async () => {
      const response = await patch(`/categories/${id}`, {});

      expect(response.status).toBe(422);
    });

    it('refuses archived: true, since DELETE is how a category is archived', async () => {
      const response = await patch(`/categories/${id}`, { archived: true });

      expect(response.status).toBe(422);
    });
  });

  describe('deleting one that has never been used', () => {
    it('removes it outright', async () => {
      const created = await data<CategoryResponse>(
        await post('/categories', { name: 'Temporary', color: '#f97316' }),
      );

      const result = await data<DeleteCategoryResponse>(await remove(`/categories/${created.id}`));

      expect(result).toEqual({ outcome: 'deleted', category: null });
      expect((await get(`/categories/${created.id}`)).status).toBe(404);

      // And the name is free again, since the row is gone.
      const again = await post('/categories', { name: 'Temporary', color: '#f97316' });
      expect(again.status).toBe(201);
      await remove(`/categories/${(await again.json<{ data: { id: string } }>()).data.id}`);
    });
  });

  // -----------------------------------------------------------------------
  // The test this module exists for.
  // -----------------------------------------------------------------------

  describe('deleting one that has been used', () => {
    let categoryId: string;

    beforeAll(async () => {
      const created = await data<CategoryResponse>(
        await post('/categories', {
          name: 'Dining out',
          color: '#ef4444',
          budget: { currency: 'USD', amount: '120' },
        }),
      );
      categoryId = created.id;

      // Spending has to exist for this to be a real test, and M6 is not built
      // yet, so the row goes in directly -- under the user's own `app.user_id`,
      // so row-level security applies exactly as it will to the API.
      await connect((sql) =>
        withUser(sql, user.id, async (tx) => {
          await tx`
            insert into expenses (user_id, category_id, name, currency, amount, spent_at)
            values (${user.id}, ${categoryId}, 'Fried rice', 'USD', '4.50',
                    timestamptz '2026-11-14 19:30:00+07')
          `;
        }),
      );
    });

    it('archives rather than deletes, and says so', async () => {
      const result = await data<DeleteCategoryResponse>(await remove(`/categories/${categoryId}`));

      expect(result.outcome).toBe('archived');
      expect(result.category).toMatchObject({
        id: categoryId,
        name: 'Dining out',
        archived: true,
        expenseCount: 1,
      });
      expect(result.category?.archivedAt).not.toBeNull();
    });

    it('keeps it out of the picker but available to report filters', async () => {
      const forPicker = await list();
      expect(forPicker.map((category) => category.id)).not.toContain(categoryId);

      const forReports = await list('?includeArchived=true');
      expect(forReports.map((category) => category.id)).toContain(categoryId);
    });

    it('leaves the old report correct: the name, colour and total all survive', async () => {
      const summary = await connect((sql) =>
        withUser(
          sql,
          user.id,
          (tx) => tx<
            {
              by_category: {
                categoryId: string;
                name: string;
                color: string;
                amount: string;
                count: number;
              }[];
            }[]
          >`
            select by_category from monthly_summary(${user.id}::uuid, date '2026-11-01')
             where currency = 'USD'
          `,
        ),
      );

      const entry = summary[0]?.by_category.find((row) => row.categoryId === categoryId);

      // This is the whole point of archiving. The category is gone from the
      // user's list, and November still says "Dining out, #ef4444, $4.50".
      expect(entry).toEqual({
        categoryId,
        name: 'Dining out',
        color: '#ef4444',
        amount: '4.50',
        count: 1,
        budget: '120.00',
        budgetCurrency: 'USD',
      });
    });

    it('does not free the name while it is archived', async () => {
      const response = await post('/categories', { name: 'Dining out', color: '#ef4444' });

      expect(response.status).toBe(409);
      const body = await response.json<{ error: { message: string } }>();
      // The message has to point at the way out, or the user is simply stuck.
      expect(body.error.message).toContain('restore it');
    });

    it('can be restored, and then takes new spending again', async () => {
      const restored = await data<CategoryResponse>(
        await patch(`/categories/${categoryId}`, { archived: false }),
      );

      expect(restored.archived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      // The budget and colour came back untouched.
      expect(restored.budget).toEqual({ currency: 'USD', amount: '120.00' });

      const forPicker = await list();
      expect(forPicker.map((category) => category.id)).toContain(categoryId);
    });

    it('is idempotent: archiving an already-archived category keeps the first date', async () => {
      const first = await data<DeleteCategoryResponse>(await remove(`/categories/${categoryId}`));
      const second = await data<DeleteCategoryResponse>(await remove(`/categories/${categoryId}`));

      expect(second.outcome).toBe('archived');
      expect(second.category?.archivedAt).toBe(first.category?.archivedAt);
    });
  });

  describe('access', () => {
    it('needs a session on every route', async () => {
      for (const [method, path] of [
        ['GET', '/categories'],
        ['POST', '/categories'],
        ['GET', '/categories/26e5309e-4cb0-4439-9d43-51ff2215b530'],
        ['PATCH', '/categories/26e5309e-4cb0-4439-9d43-51ff2215b530'],
        ['DELETE', '/categories/26e5309e-4cb0-4439-9d43-51ff2215b530'],
      ] as const) {
        const response = await call(path, {
          method,
          ...(method === 'POST' || method === 'PATCH' ? { body: {} } : {}),
        });

        expect(response.status, `${method} ${path}`).toBe(401);
      }
    });

    it('keeps one account out of another’s categories', async () => {
      const other = await accounts.register('categories-other');

      const mine = await list();
      const theirs = await call('/categories', { cookie: other.cookie });
      const theirList = await theirs.json<{ data: CategoryResponse[] }>();

      // Both have six defaults, but not the same six rows.
      expect(theirList.data).toHaveLength(6);
      const mineIds = new Set(mine.map((category) => category.id));
      expect(theirList.data.every((category) => !mineIds.has(category.id))).toBe(true);

      // And one cannot touch the other's, in either direction.
      const target = mine[0]?.id ?? '';
      expect((await call(`/categories/${target}`, { cookie: other.cookie })).status).toBe(404);
      expect(
        (
          await call(`/categories/${target}`, {
            method: 'PATCH',
            body: { name: 'Stolen' },
            cookie: other.cookie,
          })
        ).status,
      ).toBe(404);
      expect(
        (await call(`/categories/${target}`, { method: 'DELETE', cookie: other.cookie })).status,
      ).toBe(404);
    });

    it('refuses an id that is not a uuid', async () => {
      expect((await get('/categories/not-a-uuid')).status).toBe(422);
    });
  });
});

describe.skipIf(hasDatabase)('categories (skipped)', () => {
  it('needs TEST_DATABASE_URL to run', () => {
    expect(hasDatabase).toBe(false);
  });
});
