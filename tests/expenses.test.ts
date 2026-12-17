import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser } from '../src/lib/db';
import { currentMonthIn } from '../src/lib/dates';
import { createDueRecurringExpenses } from '../src/jobs/recurring.job';
import { Accounts, call, connect, data, hasDatabase, type Registered } from './helpers/api';
import type { CategoryResponse } from '../src/modules/categories/categories.schema';
import type { ExpenseResponse } from '../src/modules/expenses/expenses.schema';
import type { RecurringResponse } from '../src/modules/recurring/recurring.schema';

/**
 * PLAN 6.3: "amount <= 0 refused; spending at 23:59 / 00:01 lands on the right
 * day in Asia/Phnom_Penh; repeat created once per month."
 *
 * The middle one is the test worth reading. Phnom Penh is UTC+7, so two
 * instants **two minutes apart** -- 16:59:00Z and 17:01:00Z -- are 23:59 and
 * 00:01 there, and belong to different days. At the end of a month they belong
 * to different *months*, which is what `?month=` has to get right. A server
 * that bucketed by UTC would put both in the same day and the same month, and
 * every figure downstream would be quietly wrong for seven hours a day.
 *
 * The third is about the job being safe to run twice (PLAN 6.1), which is a
 * database guarantee rather than a JavaScript one: the repeat is claimed by an
 * UPDATE whose WHERE still requires `last_run_month` to be behind.
 */

const accounts = new Accounts();

/** 23:59 and 00:01 in Asia/Phnom_Penh, two minutes apart as instants. */
const LATE_ON_THE_22ND = '2026-12-22T16:59:00.000Z';
const EARLY_ON_THE_23RD = '2026-12-22T17:01:00.000Z';

/** The same pair across a month boundary: 30 November and 1 December, locally. */
const LAST_MINUTE_OF_NOVEMBER = '2026-11-30T16:59:00.000Z';
const FIRST_MINUTE_OF_DECEMBER = '2026-11-30T17:01:00.000Z';

interface Issue {
  field: string;
  issue: string;
}

async function issues(response: Response): Promise<Issue[]> {
  const body = await response.json<{ error: { details?: Issue[] } }>();
  return body.error.details ?? [];
}

describe.skipIf(!hasDatabase)('expenses', () => {
  let user: Registered;
  let food: CategoryResponse;
  let transport: CategoryResponse;

  beforeAll(async () => {
    user = await accounts.register('expenses');

    const categories = await data<CategoryResponse[]>(
      await call('/categories', { cookie: user.cookie }),
    );

    food = categories.find((category) => category.name === 'Food')!;
    transport = categories.find((category) => category.name === 'Transport')!;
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

  const spend = async (body: Record<string, unknown>): Promise<ExpenseResponse> =>
    data<ExpenseResponse>(
      await post('/expenses', { categoryId: food.id, name: 'Something', currency: 'USD', ...body }),
    );

  const list = async (
    query = '',
  ): Promise<{ data: ExpenseResponse[]; meta: { total: number } }> => {
    const response = await get(`/expenses${query}`);
    if (!response.ok) throw new Error(`GET /expenses${query} -> ${response.status}`);
    return response.json<{ data: ExpenseResponse[]; meta: { total: number } }>();
  };

  // -------------------------------------------------------------------------
  // PLAN 6.3, first case
  // -------------------------------------------------------------------------

  describe('the amount', () => {
    it('refuses zero', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'Nothing at all',
        currency: 'USD',
        amount: '0',
      });

      expect(response.status).toBe(422);
      expect(await issues(response)).toContainEqual({
        field: 'amount',
        issue: 'must be greater than zero',
      });
    });

    it('refuses zero written with decimals', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'Still nothing',
        currency: 'USD',
        amount: '0.00',
      });

      expect(response.status).toBe(422);
    });

    it('refuses a negative amount', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'A refund, which is not an expense',
        currency: 'USD',
        amount: '-12.50',
      });

      expect(response.status).toBe(422);
      expect(await issues(response)).toContainEqual({
        field: 'amount',
        issue: 'must be greater than zero',
      });
    });

    it('refuses riel with a subunit', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'Half a riel',
        currency: 'KHR',
        amount: '1000.50',
      });

      expect(response.status).toBe(422);
      expect(await issues(response)).toContainEqual({
        field: 'amount',
        issue: 'must be a whole number of riel',
      });
    });

    it('refuses more than two decimals in dollars', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'Too precise',
        currency: 'USD',
        amount: '12.345',
      });

      expect(response.status).toBe(422);
    });

    it('refuses an amount that is not a number', async () => {
      const response = await post('/expenses', {
        categoryId: food.id,
        name: 'With a symbol',
        currency: 'USD',
        amount: '$12.50',
      });

      expect(response.status).toBe(422);
    });

    it('accepts a positive amount and writes it the way the currency does', async () => {
      const dollars = await spend({ name: 'Coffee', amount: '4.5' });
      expect(dollars.amount).toBe('4.50');
      expect(dollars.currency).toBe('USD');

      const riel = await spend({ name: 'Noodles', currency: 'KHR', amount: '12000' });
      expect(riel.amount).toBe('12000');

      await remove(`/expenses/${dollars.id}`);
      await remove(`/expenses/${riel.id}`);
    });
  });

  // -------------------------------------------------------------------------
  // PLAN 6.3, second case
  // -------------------------------------------------------------------------

  describe('which day an expense falls on, in Asia/Phnom_Penh', () => {
    let late: ExpenseResponse;
    let early: ExpenseResponse;

    beforeAll(async () => {
      late = await spend({ name: 'Late supper', amount: '8.00', spentAt: LATE_ON_THE_22ND });
      early = await spend({ name: 'Early taxi', amount: '3.00', spentAt: EARLY_ON_THE_23RD });
    });

    afterAll(async () => {
      await remove(`/expenses/${late.id}`);
      await remove(`/expenses/${early.id}`);
    });

    it('puts 23:59 and 00:01 on different days, two minutes apart', () => {
      // The instants are two minutes apart...
      expect(Date.parse(early.spentAt) - Date.parse(late.spentAt)).toBe(2 * 60 * 1000);

      // ...and the days are not the same one.
      expect(late.localDate).toBe('2026-12-22');
      expect(early.localDate).toBe('2026-12-23');
    });

    it('reports the clock reading from the same timezone as the day', () => {
      // 16:59Z and 17:01Z are 23:59 and 00:01 in Phnom Penh. A `time` that read
      // 16:59 next to a `date` of the 22nd would be two fields in two timezones,
      // which is the bug the CSV export shipped with for about an hour.
      expect(late.localTime).toBe('23:59');
      expect(early.localTime).toBe('00:01');
    });

    it('keeps the instant it was given', () => {
      expect(late.spentAt).toBe(LATE_ON_THE_22ND);
      expect(early.spentAt).toBe(EARLY_ON_THE_23RD);
    });

    it('agrees with itself when the expense is read back', async () => {
      const again = await data<ExpenseResponse>(await get(`/expenses/${late.id}`));
      expect(again.localDate).toBe('2026-12-22');
    });
  });

  describe('which month an expense falls in', () => {
    let november: ExpenseResponse;
    let december: ExpenseResponse;

    beforeAll(async () => {
      november = await spend({
        name: 'November boundary',
        amount: '11.00',
        spentAt: LAST_MINUTE_OF_NOVEMBER,
      });
      december = await spend({
        name: 'December boundary',
        amount: '12.00',
        spentAt: FIRST_MINUTE_OF_DECEMBER,
      });
    });

    afterAll(async () => {
      await remove(`/expenses/${november.id}`);
      await remove(`/expenses/${december.id}`);
    });

    it('splits two instants two minutes apart into different months', async () => {
      expect(november.localDate).toBe('2026-11-30');
      expect(december.localDate).toBe('2026-12-01');

      const inNovember = await list('?month=2026-11&q=boundary');
      const inDecember = await list('?month=2026-12&q=boundary');

      expect(inNovember.data.map((expense) => expense.id)).toEqual([november.id]);
      expect(inDecember.data.map((expense) => expense.id)).toEqual([december.id]);
    });
  });

  // -------------------------------------------------------------------------
  // Filters, search, sort and pagination (PLAN 6.1 and 6.2)
  // -------------------------------------------------------------------------

  describe('listing', () => {
    const created: ExpenseResponse[] = [];

    beforeAll(async () => {
      // All in the same local month, so `?month=` holds them all.
      const rows = [
        { name: 'Coffee at the corner', amount: '2.50', categoryId: food.id, day: '05' },
        { name: 'Coffee beans', amount: '18.00', categoryId: food.id, day: '09' },
        { name: 'Tuk-tuk to work', amount: '1.25', categoryId: transport.id, day: '11' },
        { name: 'Bus ticket', amount: '7.00', categoryId: transport.id, day: '14' },
      ];

      for (const row of rows) {
        created.push(
          await spend({
            name: row.name,
            amount: row.amount,
            categoryId: row.categoryId,
            spentAt: `2026-10-${row.day}T05:00:00.000Z`,
          }),
        );
      }

      created.push(
        await spend({
          name: 'Market in riel',
          currency: 'KHR',
          amount: '40000',
          spentAt: '2026-10-07T05:00:00.000Z',
        }),
      );
    });

    afterAll(async () => {
      for (const expense of created) await remove(`/expenses/${expense.id}`);
      created.length = 0;
    });

    it('returns the month, newest first, with a total', async () => {
      const { data: rows, meta } = await list('?month=2026-10');

      expect(meta.total).toBe(5);
      expect(rows).toHaveLength(5);
      expect(rows.map((expense) => expense.localDate)).toEqual([
        '2026-10-14',
        '2026-10-11',
        '2026-10-09',
        '2026-10-07',
        '2026-10-05',
      ]);
    });

    it('filters by category', async () => {
      const { data: rows, meta } = await list(`?month=2026-10&categoryId=${transport.id}`);

      expect(meta.total).toBe(2);
      expect(rows.every((expense) => expense.category.name === 'Transport')).toBe(true);
    });

    it('filters by currency', async () => {
      const { data: rows } = await list('?month=2026-10&currency=KHR');

      expect(rows).toHaveLength(1);
      expect(rows[0]?.amount).toBe('40000');
    });

    it('searches the name, anywhere and case-insensitively', async () => {
      const { data: rows } = await list('?month=2026-10&q=COFFEE');

      expect(rows.map((expense) => expense.name).sort()).toEqual([
        'Coffee at the corner',
        'Coffee beans',
      ]);
    });

    it('treats % in a search as a character, not a wildcard', async () => {
      const { data: rows } = await list('?month=2026-10&q=%25');
      expect(rows).toHaveLength(0);
    });

    it('sorts by amount within one currency', async () => {
      const { data: rows } = await list('?month=2026-10&currency=USD&sort=-amount');

      expect(rows.map((expense) => expense.amount)).toEqual(['18.00', '7.00', '2.50', '1.25']);
    });

    it('sorts by name', async () => {
      const { data: rows } = await list('?month=2026-10&currency=USD&sort=name');

      expect(rows.map((expense) => expense.name)).toEqual([
        'Bus ticket',
        'Coffee at the corner',
        'Coffee beans',
        'Tuk-tuk to work',
      ]);
    });

    it('pages, and reports the total rather than the page length', async () => {
      const first = await list('?month=2026-10&sort=spentAt&page=1&pageSize=2');
      const second = await list('?month=2026-10&sort=spentAt&page=2&pageSize=2');

      expect(first.meta.total).toBe(5);
      expect(second.meta.total).toBe(5);
      expect(first.data).toHaveLength(2);
      expect(second.data).toHaveLength(2);

      // No row appears on both pages.
      const ids = new Set([...first.data, ...second.data].map((expense) => expense.id));
      expect(ids.size).toBe(4);
    });

    it('refuses a page size above the cap', async () => {
      const response = await get('/expenses?pageSize=500');
      expect(response.status).toBe(422);
    });

    it('refuses a sort it does not offer', async () => {
      const response = await get('/expenses?sort=amount%20desc');
      expect(response.status).toBe(422);
    });

    it('refuses an unknown filter rather than ignoring it', async () => {
      // A typo in a filter that silently returned everything would look like
      // "the filter does not work", which is harder to notice than a 422.
      const response = await get('/expenses?catgoryId=whatever');
      expect(response.status).toBe(422);
    });
  });

  // -------------------------------------------------------------------------
  // Editing, and the rules that outlive one request
  // -------------------------------------------------------------------------

  describe('editing', () => {
    it('changes one field and leaves the rest', async () => {
      const expense = await spend({ name: 'Mistyped', amount: '5.00' });

      const fixed = await data<ExpenseResponse>(
        await patch(`/expenses/${expense.id}`, { name: 'Spelled right' }),
      );

      expect(fixed.name).toBe('Spelled right');
      expect(fixed.amount).toBe('5.00');
      expect(fixed.spentAt).toBe(expense.spentAt);

      await remove(`/expenses/${expense.id}`);
    });

    it('refuses an amount without the currency it is in', async () => {
      const expense = await spend({ name: 'Half an edit', amount: '5.00' });

      const response = await patch(`/expenses/${expense.id}`, { amount: '6.00' });

      expect(response.status).toBe(422);
      expect(await issues(response)).toContainEqual({
        field: 'currency',
        issue: 'send amount and currency together, so the amount can be checked against it',
      });

      await remove(`/expenses/${expense.id}`);
    });

    it('refuses a currency without an amount', async () => {
      const expense = await spend({ name: 'The other half', amount: '5.00' });

      const response = await patch(`/expenses/${expense.id}`, { currency: 'KHR' });
      expect(response.status).toBe(422);

      await remove(`/expenses/${expense.id}`);
    });

    it('refuses an empty patch', async () => {
      const expense = await spend({ name: 'Unchanged', amount: '5.00' });

      const response = await patch(`/expenses/${expense.id}`, {});
      expect(response.status).toBe(422);

      await remove(`/expenses/${expense.id}`);
    });

    it('clears the note with null', async () => {
      const expense = await spend({ name: 'With a note', amount: '5.00', note: 'remember this' });
      expect(expense.note).toBe('remember this');

      const cleared = await data<ExpenseResponse>(
        await patch(`/expenses/${expense.id}`, { note: null }),
      );
      expect(cleared.note).toBeNull();

      await remove(`/expenses/${expense.id}`);
    });

    it('deletes outright, and says 404 the second time', async () => {
      const expense = await spend({ name: 'Duplicate entry', amount: '5.00' });

      expect((await remove(`/expenses/${expense.id}`)).status).toBe(204);
      expect((await remove(`/expenses/${expense.id}`)).status).toBe(404);
      expect((await get(`/expenses/${expense.id}`)).status).toBe(404);
    });
  });

  describe('categories', () => {
    it('refuses spending against an archived category', async () => {
      const category = await data<CategoryResponse>(
        await post('/categories', { name: 'Briefly used', color: '#ec4899' }),
      );

      // Archived rather than deleted, because it has spending behind it.
      const expense = await spend({
        name: 'The one that archives it',
        amount: '1.00',
        categoryId: category.id,
      });
      await remove(`/categories/${category.id}`);

      const response = await post('/expenses', {
        categoryId: category.id,
        name: 'Too late',
        currency: 'USD',
        amount: '1.00',
      });

      expect(response.status).toBe(409);
      expect(await issues(response)).toContainEqual({
        field: 'categoryId',
        issue: 'is archived',
      });

      // The expense already filed under it is untouched, and still says which
      // category it was -- that is why archiving exists.
      const kept = await data<ExpenseResponse>(await get(`/expenses/${expense.id}`));
      expect(kept.category.name).toBe('Briefly used');
      expect(kept.category.archived).toBe(true);

      await remove(`/expenses/${expense.id}`);
      await remove(`/categories/${category.id}`);
    });

    it('refuses a category id that is not the user’s', async () => {
      const stranger = await accounts.register('expenses-stranger');
      const theirs = await data<CategoryResponse[]>(
        await call('/categories', { cookie: stranger.cookie }),
      );

      const response = await post('/expenses', {
        categoryId: theirs[0]!.id,
        name: 'Not mine to file',
        currency: 'USD',
        amount: '1.00',
      });

      // 404, not 403: row-level security removed the category before this code
      // ran, so "not yours" and "not there" are the same answer.
      expect(response.status).toBe(404);
    });
  });

  describe('another account', () => {
    it('cannot read or change an expense of this one', async () => {
      const expense = await spend({ name: 'Private', amount: '5.00' });
      const stranger = await accounts.register('expenses-nosy');

      const read = await call(`/expenses/${expense.id}`, { cookie: stranger.cookie });
      expect(read.status).toBe(404);

      const edited = await call(`/expenses/${expense.id}`, {
        method: 'PATCH',
        body: { name: 'Changed by someone else' },
        cookie: stranger.cookie,
      });
      expect(edited.status).toBe(404);

      const deleted = await call(`/expenses/${expense.id}`, {
        method: 'DELETE',
        cookie: stranger.cookie,
      });
      expect(deleted.status).toBe(404);

      // Still exactly as it was.
      const mine = await data<ExpenseResponse>(await get(`/expenses/${expense.id}`));
      expect(mine.name).toBe('Private');

      await remove(`/expenses/${expense.id}`);
    });

    it('is refused without a session at all', async () => {
      expect((await call('/expenses')).status).toBe(401);
    });
  });
});

// ---------------------------------------------------------------------------
// PLAN 6.3, third case. Its own account, so the job's inserts cannot disturb
// the counts the suite above makes.
// ---------------------------------------------------------------------------

describe.skipIf(!hasDatabase)('monthly repeats', () => {
  const repeatAccounts = new Accounts();
  let user: Registered;
  let housing: CategoryResponse;

  beforeAll(async () => {
    user = await repeatAccounts.register('repeats');

    const categories = await data<CategoryResponse[]>(
      await call('/categories', { cookie: user.cookie }),
    );
    housing = categories.find((category) => category.name === 'Housing')!;
  });

  afterAll(async () => {
    await repeatAccounts.cleanUp();
  });

  const get = (path: string): Promise<Response> => call(path, { cookie: user.cookie });

  const post = (path: string, body: unknown): Promise<Response> =>
    call(path, { method: 'POST', body, cookie: user.cookie });

  const patch = (path: string, body: unknown): Promise<Response> =>
    call(path, { method: 'PATCH', body, cookie: user.cookie });

  const remove = (path: string): Promise<Response> =>
    call(path, { method: 'DELETE', cookie: user.cookie });

  const addRepeat = async (body: Record<string, unknown> = {}): Promise<RecurringResponse> =>
    data<RecurringResponse>(
      await post('/recurring-expenses', {
        categoryId: housing.id,
        name: 'Rent',
        currency: 'USD',
        amount: '300.00',
        dayOfMonth: 1,
        paymentMethod: 'bank',
        ...body,
      }),
    );

  /** This user's spending created by a repeat, newest first. */
  const fromRepeats = async (id: string): Promise<ExpenseResponse[]> => {
    const body = await (await get('/expenses?pageSize=100')).json<{ data: ExpenseResponse[] }>();
    return body.data.filter((expense) => expense.recurringId === id);
  };

  it('refuses a day a month might not have', async () => {
    for (const dayOfMonth of [0, 29, 31]) {
      const response = await post('/recurring-expenses', {
        categoryId: housing.id,
        name: 'Impossible',
        currency: 'USD',
        amount: '1.00',
        dayOfMonth,
      });

      expect(response.status).toBe(422);
    }
  });

  it('refuses an amount of zero, like an expense', async () => {
    const response = await post('/recurring-expenses', {
      categoryId: housing.id,
      name: 'Free',
      currency: 'USD',
      amount: '0',
      dayOfMonth: 1,
    });

    expect(response.status).toBe(422);
  });

  it('does not back-fill a day that has already arrived', async () => {
    // Day 1 has passed, or is today, on every day of every month.
    const repeat = await addRepeat();
    const thisMonth = currentMonthIn('Asia/Phnom_Penh');

    expect(repeat.lastRunMonth).toBe(thisMonth);
    expect(repeat.nextRunOn?.slice(0, 7)).not.toBe(thisMonth);

    // And the job agrees: nothing of this user's is due.
    await connect(createDueRecurringExpenses);
    expect(await fromRepeats(repeat.id)).toHaveLength(0);

    await remove(`/recurring-expenses/${repeat.id}`);
  });

  it('reports no next run while paused', async () => {
    const repeat = await addRepeat({ active: false });
    expect(repeat.nextRunOn).toBeNull();

    const resumed = await data<RecurringResponse>(
      await patch(`/recurring-expenses/${repeat.id}`, { active: true }),
    );
    expect(resumed.nextRunOn).not.toBeNull();

    await remove(`/recurring-expenses/${repeat.id}`);
  });

  it('creates the expense once a month, however many times the job runs', async () => {
    const repeat = await addRepeat({ name: 'Rent, due' });

    // Wind `last_run_month` back so the repeat looks like one that has existed
    // since before this month -- which is the state the job is written for, and
    // the state a repeat created last month would be in now.
    await connect((sql) =>
      withUser(
        sql,
        user.id,
        (tx) => tx`
          update recurring_expenses set last_run_month = '2000-01-01' where id = ${repeat.id}
        `,
      ),
    );

    const due = await data<RecurringResponse>(await get(`/recurring-expenses/${repeat.id}`));
    expect(due.nextRunOn?.slice(0, 7)).toBe(currentMonthIn('Asia/Phnom_Penh'));

    const first = await connect(createDueRecurringExpenses);
    expect(first).toBeGreaterThan(0);

    const afterOne = await fromRepeats(repeat.id);
    expect(afterOne).toHaveLength(1);

    const created = afterOne[0]!;
    expect(created.name).toBe('Rent, due');
    expect(created.amount).toBe('300.00');
    expect(created.paymentMethod).toBe('bank');
    expect(created.category.name).toBe('Housing');
    // Dated the day the repeat names, in the user's own calendar.
    expect(created.localDate).toBe(due.nextRunOn);

    // The claim is recorded, so the UI can see this month is done.
    const claimed = await data<RecurringResponse>(await get(`/recurring-expenses/${repeat.id}`));
    expect(claimed.lastRunMonth).toBe(currentMonthIn('Asia/Phnom_Penh'));
    expect(claimed.nextRunOn?.slice(0, 7)).not.toBe(claimed.lastRunMonth);

    // Running it again creates nothing. The first call claimed everything that
    // was due, so the global count is zero too.
    const second = await connect(createDueRecurringExpenses);
    expect(second).toBe(0);
    expect(await fromRepeats(repeat.id)).toHaveLength(1);

    // A third time, for the retry Cloudflare might send.
    await connect(createDueRecurringExpenses);
    expect(await fromRepeats(repeat.id)).toHaveLength(1);

    await remove(`/expenses/${created.id}`);
    await remove(`/recurring-expenses/${repeat.id}`);
  });

  it('creates nothing while paused, even when the month is due', async () => {
    const repeat = await addRepeat({ name: 'Rent, paused', active: false });

    await connect((sql) =>
      withUser(
        sql,
        user.id,
        (tx) => tx`
          update recurring_expenses set last_run_month = '2000-01-01' where id = ${repeat.id}
        `,
      ),
    );

    await connect(createDueRecurringExpenses);
    expect(await fromRepeats(repeat.id)).toHaveLength(0);

    await remove(`/recurring-expenses/${repeat.id}`);
  });

  it('keeps the spending it created when the repeat is deleted', async () => {
    const repeat = await addRepeat({ name: 'Rent, then gone' });

    await connect((sql) =>
      withUser(
        sql,
        user.id,
        (tx) => tx`
          update recurring_expenses set last_run_month = '2000-01-01' where id = ${repeat.id}
        `,
      ),
    );

    await connect(createDueRecurringExpenses);
    const [created] = await fromRepeats(repeat.id);
    expect(created).toBeDefined();

    expect((await remove(`/recurring-expenses/${repeat.id}`)).status).toBe(204);

    // Still there, no longer pointing at a rule that no longer exists.
    const orphan = await data<ExpenseResponse>(await get(`/expenses/${created!.id}`));
    expect(orphan.name).toBe('Rent, then gone');
    expect(orphan.recurringId).toBeNull();

    await remove(`/expenses/${created!.id}`);
  });

  it('does not let an edit change which month has already run', async () => {
    const repeat = await addRepeat({ name: 'Rent, moved' });
    const before = repeat.lastRunMonth;

    const moved = await data<RecurringResponse>(
      await patch(`/recurring-expenses/${repeat.id}`, {
        dayOfMonth: 20,
        amount: '350.00',
        currency: 'USD',
      }),
    );

    expect(moved.dayOfMonth).toBe(20);
    expect(moved.amount).toBe('350.00');
    expect(moved.lastRunMonth).toBe(before);

    await remove(`/recurring-expenses/${repeat.id}`);
  });

  it('cannot be read by another account', async () => {
    const repeat = await addRepeat({ name: 'Rent, private' });
    const stranger = await repeatAccounts.register('repeats-nosy');

    const read = await call(`/recurring-expenses/${repeat.id}`, { cookie: stranger.cookie });
    expect(read.status).toBe(404);

    await remove(`/recurring-expenses/${repeat.id}`);
  });
});
