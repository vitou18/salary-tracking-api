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

  /**
   * Icons live on a separate upload service. What this API stores is the bare
   * filename, and what it refuses is anything that would let a caller choose
   * the host -- see the `icon` schema for why that matters.
   */
  describe('icons', () => {
    const create = (name: string, icon: unknown): Promise<Response> =>
      post('/categories', { name, color: '#6366f1', icon });

    it('takes a filename and gives back both the name and the URL', async () => {
      const created = await data<CategoryResponse>(await create('Icon plain', 'a3f1c0-food.png'));

      expect(created.icon).toBe('a3f1c0-food.png');
      expect(created.iconUrl).toBe('https://uploads.vitou.site/files/uploads/a3f1c0-food.png');
    });

    it('reduces a full URL on the upload service to the filename', async () => {
      const created = await data<CategoryResponse>(
        await create('Icon url', 'https://uploads.vitou.site/files/uploads/b7-transport.webp'),
      );

      expect(created.icon).toBe('b7-transport.webp');
      expect(created.iconUrl).toBe('https://uploads.vitou.site/files/uploads/b7-transport.webp');
    });

    it('drops a cache-busting query string', async () => {
      const created = await data<CategoryResponse>(await create('Icon query', 'c9-home.jpg?v=2'));

      expect(created.icon).toBe('c9-home.jpg');
    });

    it('refuses a URL on any other host', async () => {
      for (const value of [
        'https://evil.example/x.png',
        'https://uploads.vitou.site.evil.example/files/uploads/x.png',
        'javascript:alert(1)//x.png',
        'data:image/png;base64,AAAA',
      ]) {
        const response = await create(`Icon ${value}`, value);
        expect(response.status, value).toBe(422);
      }
    });

    it('refuses anything that is not a plain filename', async () => {
      for (const value of [
        '../../../etc/passwd.png',
        'nested/path/x.png',
        'nested\\path\\x.png',
        'a..b.png',
        '.hidden.png',
        'noextension',
        'x.exe',
        '',
      ]) {
        const response = await create(`Icon ${value}`, value);
        expect(response.status, JSON.stringify(value)).toBe(422);
      }
    });

    it('refuses .svg, which can carry script on a shared host', async () => {
      const response = await create('Icon svg', 'logo.svg');

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('extensions');
    });

    it('sets and clears one on an existing category', async () => {
      const created = await data<CategoryResponse>(await create('Icon patch', 'first.png'));

      const changed = await data<CategoryResponse>(
        await patch(`/categories/${created.id}`, { icon: 'second.gif' }),
      );
      expect(changed.icon).toBe('second.gif');

      const cleared = await data<CategoryResponse>(
        await patch(`/categories/${created.id}`, { icon: null }),
      );
      expect(cleared.icon).toBeNull();
      expect(cleared.iconUrl).toBeNull();

      // Left out of the body, so left alone -- not cleared again.
      const renamed = await data<CategoryResponse>(
        await patch(`/categories/${created.id}`, { icon: 'third.avif' }),
      );
      const untouched = await data<CategoryResponse>(
        await patch(`/categories/${created.id}`, { name: 'Icon patched' }),
      );
      expect(renamed.icon).toBe('third.avif');
      expect(untouched.icon).toBe('third.avif');
    });

    it('is null on the six that come with the account', async () => {
      const categories = await list();
      const food = categories.find((category) => category.name === 'Food');

      expect(food?.icon).toBeNull();
      expect(food?.iconUrl).toBeNull();
    });
  });

  /**
   * PLAN 5.1 gives categories a `sortOrder`; a drag is the only thing that ever
   * sets more than one of them, and it has to be all or nothing.
   */
  describe('reordering (drag and drop)', () => {
    let dragger: Registered;

    const order = (ids: string[], cookie = dragger.cookie): Promise<Response> =>
      call('/categories/order', { method: 'PUT', body: { ids }, cookie });

    const names = async (): Promise<string[]> => {
      const response = await call('/categories', { cookie: dragger.cookie });
      const body = await response.json<{ data: CategoryResponse[] }>();
      return body.data.map((category) => category.name);
    };

    const idsByName = async (): Promise<Map<string, string>> => {
      const response = await call('/categories', { cookie: dragger.cookie });
      const body = await response.json<{ data: CategoryResponse[] }>();
      return new Map(body.data.map((category) => [category.name, category.id]));
    };

    beforeAll(async () => {
      dragger = await accounts.register('categories-order');
    });

    it('puts the list in the order given, numbered from one', async () => {
      const ids = await idsByName();
      const wanted = ['Other', 'Health', 'Utilities', 'Housing', 'Transport', 'Food'];

      const response = await order(wanted.map((name) => ids.get(name) ?? ''));
      expect(response.status).toBe(200);

      const body = await response.json<{ data: CategoryResponse[] }>();
      expect(body.data.map((category) => category.name)).toEqual(wanted);
      expect(body.data.map((category) => category.sortOrder)).toEqual([1, 2, 3, 4, 5, 6]);

      // And it stuck: the plain list agrees.
      expect(await names()).toEqual(wanted);
    });

    it('changes nothing the second time', async () => {
      const ids = await idsByName();
      const wanted = ['Other', 'Health', 'Utilities', 'Housing', 'Transport', 'Food'];
      const before = await data<CategoryResponse[]>(
        await call('/categories', { cookie: dragger.cookie }),
      );

      await order(wanted.map((name) => ids.get(name) ?? ''));

      const after = await data<CategoryResponse[]>(
        await call('/categories', { cookie: dragger.cookie }),
      );

      expect(after.map((category) => category.name)).toEqual(wanted);
      // `updated_at` moves only for rows that actually changed position, so a
      // repeat of the same arrangement is invisible.
      expect(after.map((category) => category.updatedAt)).toEqual(
        before.map((category) => category.updatedAt),
      );
    });

    it('places a category left out of the list after the ones listed', async () => {
      const ids = await idsByName();

      const response = await order([ids.get('Food') ?? '', ids.get('Transport') ?? '']);
      expect(response.status).toBe(200);

      // The four omitted keep the order they already had, which was the reverse
      // arrangement from the first test minus the two now at the front.
      expect(await names()).toEqual([
        'Food',
        'Transport',
        'Other',
        'Health',
        'Utilities',
        'Housing',
      ]);
    });

    it('refuses an id from another account, and moves nothing', async () => {
      const before = await names();
      const ids = await idsByName();
      const stranger = (await list())[0]?.id ?? '';

      const response = await order([stranger, ids.get('Food') ?? '']);

      expect(response.status).toBe(404);
      expect(await names()).toEqual(before);
    });

    it('refuses an id that does not exist at all', async () => {
      const response = await order(['26e5309e-4cb0-4439-9d43-51ff2215b530']);

      expect(response.status).toBe(404);
    });

    it('refuses a repeated id, since that is not an order', async () => {
      const ids = await idsByName();
      const food = ids.get('Food') ?? '';

      const response = await order([food, food]);

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('must not repeat');
    });

    it('refuses an empty list and a list that is not uuids', async () => {
      expect((await order([])).status).toBe(422);
      expect(
        (
          await call('/categories/order', {
            method: 'PUT',
            body: { ids: 'Food' },
            cookie: dragger.cookie,
          })
        ).status,
      ).toBe(422);
      expect((await order(['not-a-uuid'])).status).toBe(422);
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
        ['PUT', '/categories/order'],
      ] as const) {
        const response = await call(path, {
          method,
          ...(method === 'POST' || method === 'PATCH' || method === 'PUT' ? { body: {} } : {}),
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
