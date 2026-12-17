import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUser } from '../src/lib/db';
import {
  currentMonthIn,
  daysInMonth,
  daysRemainingIn,
  parseMonth,
  todayIn,
} from '../src/lib/dates';
import { Accounts, call, connect, data, hasDatabase, type Registered } from './helpers/api';
import type { CategoryResponse } from '../src/modules/categories/categories.schema';
import type { DashboardResponse } from '../src/modules/dashboard/dashboard.schema';

/**
 * PLAN 7.3: "numbers match the database for the demo month".
 *
 * The check is literal. The suite builds a month of its own -- income, budgets
 * and a known set of spending in both currencies -- and then asks Postgres,
 * directly and separately, what it holds. The dashboard's figures have to equal
 * those sums, not figures this test worked out for itself; a test that
 * recomputed the formula in TypeScript would agree with a wrong implementation
 * as readily as a right one.
 *
 * It builds its own month rather than reading the seeded demo account because
 * row-level security hides that account from a test user, which is exactly as
 * it should be.
 *
 * The arithmetic and the alert rules are pinned separately, with no database,
 * in tests/dashboard-formulas.test.ts.
 */

const TIMEZONE = 'Asia/Phnom_Penh';

/** A month wholly in the past, so its figures never move while the suite runs. */
const PAST_MONTH = '2026-10';

/** Local noon on a day of the past month, as the instant to store. */
const noonOn = (day: string): string => `${PAST_MONTH}-${day}T05:00:00.000Z`;

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('dashboard', () => {
  let user: Registered;
  let food: CategoryResponse;
  let transport: CategoryResponse;

  beforeAll(async () => {
    user = await accounts.register('dashboard');

    const categories = await data<CategoryResponse[]>(
      await call('/categories', { cookie: user.cookie }),
    );
    food = categories.find((category) => category.name === 'Food')!;
    transport = categories.find((category) => category.name === 'Transport')!;

    // $1,200 and 2,000,000៛ a month, the same figures the seed uses.
    const settings = await call('/income-settings', {
      method: 'PUT',
      cookie: user.cookie,
      body: {
        mode: 'fixed',
        payday: 1,
        defaults: [
          { currency: 'USD', amount: '1200.00' },
          { currency: 'KHR', amount: '2000000' },
        ],
      },
    });
    if (settings.status !== 200) throw new Error(`income settings -> ${settings.status}`);

    // A $120 budget on Food, so the over-budget rule has something to trip on.
    const budget = await call(`/categories/${food.id}`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { budget: { currency: 'USD', amount: '120.00' } },
    });
    if (budget.status !== 200) throw new Error(`budget -> ${budget.status}`);

    const rows = [
      { categoryId: food.id, name: 'Groceries', currency: 'USD', amount: '95.40', day: '03' },
      { categoryId: food.id, name: 'Dinner out', currency: 'USD', amount: '38.55', day: '11' },
      { categoryId: transport.id, name: 'Fuel', currency: 'USD', amount: '42.00', day: '14' },
      { categoryId: food.id, name: 'Market', currency: 'KHR', amount: '82000', day: '05' },
      { categoryId: transport.id, name: 'Tuk-tuk', currency: 'KHR', amount: '40000', day: '09' },
    ];

    for (const row of rows) {
      const response = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: {
          categoryId: row.categoryId,
          name: row.name,
          currency: row.currency,
          amount: row.amount,
          spentAt: noonOn(row.day),
        },
      });
      if (response.status !== 201) {
        throw new Error(`${row.name} -> ${response.status}: ${await response.text()}`);
      }
    }
  });

  afterAll(async () => {
    await accounts.cleanUp();
  });

  const get = (query = ''): Promise<Response> =>
    call(`/dashboard${query}`, { cookie: user.cookie });

  const dashboard = async (query = ''): Promise<DashboardResponse> =>
    data<DashboardResponse>(await get(query));

  const block = (
    view: DashboardResponse,
    currency: 'USD' | 'KHR',
  ): DashboardResponse['currencies'][number] => {
    const found = view.currencies.find((entry) => entry.currency === currency);
    if (!found) throw new Error(`no ${currency} block in the dashboard`);
    return found;
  };

  /** What Postgres itself says was spent in that month, asked separately. */
  const spentAccordingToPostgres = async (
    month: string,
    currency: 'USD' | 'KHR',
  ): Promise<{ total: string; count: number }> => {
    const first = parseMonth(month)!.firstDay;

    return connect((sql) =>
      withUser(sql, user.id, async (tx) => {
        const [row] = await tx<{ total: string; count: number }[]>`
          select coalesce(sum(e.amount), 0)::text as total, count(*)::int as count
            from expenses e
            join users u on u.id = e.user_id
           where e.currency = ${currency}
             and e.spent_at >= (select starts_at from public.user_month_range(u.timezone, ${first}))
             and e.spent_at <  (select ends_at   from public.user_month_range(u.timezone, ${first}))
        `;
        return row!;
      }),
    );
  };

  // -------------------------------------------------------------------------
  // PLAN 7.3
  // -------------------------------------------------------------------------

  describe('the numbers match the database', () => {
    it('reports the spending Postgres holds, per currency', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);

      const usd = await spentAccordingToPostgres(PAST_MONTH, 'USD');
      const khr = await spentAccordingToPostgres(PAST_MONTH, 'KHR');

      // 95.40 + 38.55 + 42.00, and 82000 + 40000 -- but asserted against the
      // database rather than against those additions.
      expect(usd.total).toBe('175.95');
      expect(khr.total).toBe('122000.00');

      expect(block(view, 'USD').spent).toBe('175.95');
      expect(block(view, 'USD').expenseCount).toBe(usd.count);
      // KHR is written without decimals, which is the only difference.
      expect(block(view, 'KHR').spent).toBe('122000');
      expect(block(view, 'KHR').expenseCount).toBe(khr.count);
    });

    it('reports the income the formula resolves, and the difference', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);
      const usd = block(view, 'USD');

      expect(usd.income).toBe('1200.00');
      expect(usd.remaining).toBe('1024.05');

      const khr = block(view, 'KHR');
      expect(khr.income).toBe('2000000');
      expect(khr.remaining).toBe('1878000');
    });

    it('agrees with GET /income/{month}, which applies the same rule', async () => {
      const resolved = await data<{ amounts: { currency: string; amount: string }[] }>(
        await call(`/income/${PAST_MONTH}`, { cookie: user.cookie }),
      );
      const view = await dashboard(`?month=${PAST_MONTH}`);

      for (const amount of resolved.amounts) {
        expect(block(view, amount.currency as 'USD' | 'KHR').income).toBe(amount.amount);
      }
    });

    it('groups by category, largest first, with the budget it was given', async () => {
      const usd = block(await dashboard(`?month=${PAST_MONTH}`), 'USD');

      // Food is 95.40 + 38.55; Transport is 42.00. Largest first.
      expect(usd.byCategory.map((entry) => [entry.name, entry.amount])).toEqual([
        ['Food', '133.95'],
        ['Transport', '42.00'],
      ]);

      const foodTotal = usd.byCategory.find((entry) => entry.name === 'Food')!;
      expect(foodTotal.budget).toBe('120.00');
      expect(foodTotal.overBudget).toBe(true);
      expect(foodTotal.count).toBe(2);

      const transportTotal = usd.byCategory.find((entry) => entry.name === 'Transport')!;
      expect(transportTotal.budget).toBeNull();
      expect(transportTotal.overBudget).toBe(false);
    });

    it('does not show a USD budget against riel spending', async () => {
      // A $120 food budget says nothing about riel, so the KHR block carries no
      // budget for Food rather than comparing figures that cannot be compared.
      const khr = block(await dashboard(`?month=${PAST_MONTH}`), 'KHR');
      const foodTotal = khr.byCategory.find((entry) => entry.name === 'Food')!;

      expect(foodTotal.amount).toBe('82000');
      expect(foodTotal.budget).toBeNull();
      expect(foodTotal.overBudget).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // The formulas, on real figures
  // -------------------------------------------------------------------------

  describe('the per-day figures', () => {
    it('divides the income over the whole month, rounded down', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);

      // October has 31 days. 1200 / 31 = 38.7096... -> 38.70.
      expect(view.daysInMonth).toBe(31);
      expect(block(view, 'USD').dailyLimit).toBe('38.70');
      // 2,000,000 / 31 = 64,516.129 -> a whole 64,516 riel.
      expect(block(view, 'KHR').dailyLimit).toBe('64516');
    });

    it('has no safe-per-day for a month that is over', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);

      expect(view.isCurrentMonth).toBe(false);
      expect(view.daysRemaining).toBe(0);
      expect(block(view, 'USD').safePerDay).toBeNull();
      expect(block(view, 'KHR').safePerDay).toBeNull();
    });

    it('spreads what is left over the days that are left, this month', async () => {
      const view = await dashboard();
      const month = parseMonth(currentMonthIn(TIMEZONE))!;
      const today = todayIn(TIMEZONE);

      expect(view.month).toBe(month.month);
      expect(view.today).toBe(today);
      expect(view.isCurrentMonth).toBe(true);
      expect(view.daysInMonth).toBe(daysInMonth(month.year, month.monthOfYear));
      expect(view.daysRemaining).toBe(daysRemainingIn(month, today));

      // Nothing has been spent this month, so everything is still safe:
      // 1200 / daysRemaining, rounded down.
      const usd = block(view, 'USD');
      expect(usd.spent).toBe('0.00');
      expect(usd.remaining).toBe('1200.00');
      expect(usd.safePerDay).not.toBeNull();
    });
  });

  describe('today', () => {
    it('counts only today, and lists it', async () => {
      const before = await dashboard();
      expect(before.todayItems).toHaveLength(0);
      expect(block(before, 'USD').spentToday).toBe('0.00');

      const logged = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: { categoryId: food.id, name: 'Coffee, today', currency: 'USD', amount: '2.75' },
      });
      expect(logged.status).toBe(201);
      const expenseId = (await logged.json<{ data: { id: string } }>()).data.id;

      const after = await dashboard();
      expect(block(after, 'USD').spentToday).toBe('2.75');
      expect(after.todayItems.map((item) => item.name)).toEqual(['Coffee, today']);
      expect(after.todayItems[0]?.localDate).toBe(todayIn(TIMEZONE));
      expect(after.recent[0]?.name).toBe('Coffee, today');

      // The past month knows nothing about it.
      const past = await dashboard(`?month=${PAST_MONTH}`);
      expect(past.todayItems).toHaveLength(0);
      expect(block(past, 'USD').spentToday).toBe('0.00');

      await call(`/expenses/${expenseId}`, { method: 'DELETE', cookie: user.cookie });
    });

    it('lists the most recent items of the month being shown', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);

      // Five were logged; newest first by the instant they were spent.
      expect(view.recent.map((item) => item.name)).toEqual([
        'Fuel',
        'Dinner out',
        'Tuk-tuk',
        'Market',
        'Groceries',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // Alerts
  // -------------------------------------------------------------------------

  describe('alerts', () => {
    it('reports the category that is over its budget, with figures and no sentence', async () => {
      const view = await dashboard(`?month=${PAST_MONTH}`);
      const overBudget = view.alerts.filter((alert) => alert.code === 'CATEGORY_OVER');

      expect(overBudget).toHaveLength(1);
      expect(overBudget[0]).toEqual({
        code: 'CATEGORY_OVER',
        currency: 'USD',
        limit: '120.00',
        actual: '133.95',
        categoryId: food.id,
        categoryName: 'Food',
        thresholdPct: null,
      });

      // No prose anywhere in it -- the UI writes the words, in the user's own
      // language.
      expect(Object.keys(overBudget[0]!)).not.toContain('message');
    });

    it('says nothing about the monthly threshold at 15 per cent of income', async () => {
      // 175.95 of 1200 is nowhere near 80%.
      const view = await dashboard(`?month=${PAST_MONTH}`);
      expect(view.alerts.filter((alert) => alert.code === 'MONTHLY_THRESHOLD')).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Which blocks appear at all
  // -------------------------------------------------------------------------

  describe('the currency blocks', () => {
    it('shows spending in a currency the user has no income in', async () => {
      const dollarsOnly = await accounts.register('dashboard-usd-only');
      const categories = await data<CategoryResponse[]>(
        await call('/categories', { cookie: dollarsOnly.cookie }),
      );

      await call('/income-settings', {
        method: 'PUT',
        cookie: dollarsOnly.cookie,
        body: { mode: 'fixed', payday: 1, defaults: [{ currency: 'USD', amount: '800.00' }] },
      });

      await call('/expenses', {
        method: 'POST',
        cookie: dollarsOnly.cookie,
        body: {
          categoryId: categories[0]!.id,
          name: 'Paid in riel, just once',
          currency: 'KHR',
          amount: '20000',
        },
      });

      const view = await data<DashboardResponse>(
        await call('/dashboard', { cookie: dollarsOnly.cookie }),
      );

      const khr = view.currencies.find((entry) => entry.currency === 'KHR');
      expect(khr).toBeDefined();
      // Real money went somewhere, so it is shown -- but there is no income to
      // measure it against, and that is reported as null rather than zero.
      expect(khr?.spent).toBe('20000');
      expect(khr?.income).toBeNull();
      expect(khr?.remaining).toBeNull();
      expect(khr?.safePerDay).toBeNull();
      expect(khr?.dailyLimit).toBeNull();
    });

    it('leaves out a currency with neither income nor spending', async () => {
      const fresh = await accounts.register('dashboard-fresh');

      await call('/income-settings', {
        method: 'PUT',
        cookie: fresh.cookie,
        body: { mode: 'fixed', payday: 1, defaults: [{ currency: 'USD', amount: '500.00' }] },
      });

      const view = await data<DashboardResponse>(
        await call('/dashboard', { cookie: fresh.cookie }),
      );

      expect(view.currencies.map((entry) => entry.currency)).toEqual(['USD']);
    });

    it('returns no blocks at all for an account that has set nothing up', async () => {
      // Register leaves income_settings with no defaults, so there is nothing
      // to report in either currency -- an empty list, not two blocks of zeroes.
      const blank = await accounts.register('dashboard-blank');
      const view = await data<DashboardResponse>(
        await call('/dashboard', { cookie: blank.cookie }),
      );

      expect(view.currencies).toEqual([]);
      expect(view.alerts).toEqual([]);
      expect(view.todayItems).toEqual([]);
      // The month itself is still answered, so the screen has something to draw.
      expect(view.month).toBe(currentMonthIn(TIMEZONE));
      expect(view.daysInMonth).toBeGreaterThan(27);
    });
  });

  describe('the request itself', () => {
    it('refuses a month that is not a month', async () => {
      expect((await get('?month=December')).status).toBe(422);
      expect((await get('?month=2026-13')).status).toBe(422);
    });

    it('refuses an unknown parameter rather than ignoring it', async () => {
      expect((await get('?moth=2026-10')).status).toBe(422);
    });

    it('needs a session', async () => {
      expect((await call('/dashboard')).status).toBe(401);
    });
  });
});
