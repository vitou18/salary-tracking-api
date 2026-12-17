import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Accounts, call, data, hasDatabase, type Registered } from './helpers/api';
import type {
  IncomeSettingsResponse,
  MonthlyIncomeResponse,
  ResolvedIncomeResponse,
} from '../src/modules/income/income.schema';

/**
 * PLAN 4.3: "default only; one month overridden; override deleted falls back."
 *
 * That is one rule stated three ways, and it is the rule every later milestone
 * reads income through, so each of the three gets an assertion against the real
 * database rather than a unit test of the formula in isolation.
 */

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('income', () => {
  let user: Registered;

  beforeAll(async () => {
    user = await accounts.register('income');
  });

  afterAll(async () => {
    await accounts.cleanUp();
  });

  const get = (path: string): Promise<Response> => call(path, { cookie: user.cookie });

  const put = (path: string, body: unknown): Promise<Response> =>
    call(path, { method: 'PUT', body, cookie: user.cookie });

  const remove = (path: string): Promise<Response> =>
    call(path, { method: 'DELETE', cookie: user.cookie });

  describe('settings', () => {
    it('starts with a row, created at register, and no income in either currency', async () => {
      const settings = await data<IncomeSettingsResponse>(await get('/income-settings'));

      expect(settings.mode).toBe('fixed');
      expect(settings.payday).toBe(1);
      // Not "0.00" in each currency: no income recorded is a different thing
      // from an income of nothing.
      expect(settings.defaults).toEqual([]);
    });

    it('stores a default per currency, each written the way its currency is', async () => {
      const settings = await data<IncomeSettingsResponse>(
        await put('/income-settings', {
          mode: 'fixed',
          payday: 25,
          defaults: [
            { currency: 'USD', amount: '1200' },
            { currency: 'KHR', amount: '2000000' },
          ],
        }),
      );

      expect(settings.payday).toBe(25);
      expect(settings.defaults).toEqual([
        { currency: 'USD', amount: '1200.00' },
        { currency: 'KHR', amount: '2000000' },
      ]);

      // And it survives the round trip to Postgres and back.
      const read = await data<IncomeSettingsResponse>(await get('/income-settings'));
      expect(read.defaults).toEqual(settings.defaults);
    });

    it('clears a currency left out of the body, because PUT replaces', async () => {
      const settings = await data<IncomeSettingsResponse>(
        await put('/income-settings', {
          mode: 'fixed',
          payday: 25,
          defaults: [{ currency: 'USD', amount: '1200.00' }],
        }),
      );

      expect(settings.defaults).toEqual([{ currency: 'USD', amount: '1200.00' }]);

      // Put it back for the tests below.
      await put('/income-settings', {
        mode: 'fixed',
        payday: 25,
        defaults: [
          { currency: 'USD', amount: '1200.00' },
          { currency: 'KHR', amount: '2000000' },
        ],
      });
    });

    it('refuses a fraction of a riel', async () => {
      const response = await put('/income-settings', {
        mode: 'fixed',
        payday: 1,
        defaults: [{ currency: 'KHR', amount: '1000.50' }],
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toBe('must be a whole number of riel');
    });

    it('refuses a payday no month is guaranteed to have', async () => {
      const response = await put('/income-settings', {
        mode: 'fixed',
        payday: 31,
        defaults: [{ currency: 'USD', amount: '1200.00' }],
      });

      expect(response.status).toBe(422);
    });

    it('refuses the same currency twice', async () => {
      const response = await put('/income-settings', {
        mode: 'fixed',
        payday: 1,
        defaults: [
          { currency: 'USD', amount: '1200.00' },
          { currency: 'USD', amount: '1300.00' },
        ],
      });

      expect(response.status).toBe(422);
    });
  });

  // -----------------------------------------------------------------------
  // The three cases PLAN 4.3 names.
  // -----------------------------------------------------------------------

  describe('the formula: month override, else default', () => {
    it('1. default only: a month with no override takes the default', async () => {
      const resolved = await data<ResolvedIncomeResponse>(await get('/income/2026-11'));

      expect(resolved.amounts).toEqual([
        { currency: 'USD', amount: '1200.00', source: 'default' },
        { currency: 'KHR', amount: '2000000', source: 'default' },
      ]);

      // And there is no override to list.
      expect((await get('/monthly-incomes/2026-11')).status).toBe(404);
    });

    it('2. one month overridden: that month wins, others do not move', async () => {
      const saved = await data<MonthlyIncomeResponse>(
        await put('/monthly-incomes/2026-12', {
          amounts: [{ currency: 'USD', amount: '1500.00', note: 'Year-end bonus' }],
        }),
      );

      expect(saved).toEqual({
        month: '2026-12',
        amounts: [{ currency: 'USD', amount: '1500.00', note: 'Year-end bonus' }],
      });

      const december = await data<ResolvedIncomeResponse>(await get('/income/2026-12'));

      expect(december.amounts).toEqual([
        { currency: 'USD', amount: '1500.00', source: 'override' },
        // KHR had no override, so it still comes from the default. One currency
        // overridden must not drag the other with it.
        { currency: 'KHR', amount: '2000000', source: 'default' },
      ]);

      // November is untouched.
      const november = await data<ResolvedIncomeResponse>(await get('/income/2026-11'));
      expect(november.amounts.every((entry) => entry.source === 'default')).toBe(true);
    });

    it('3. override deleted: the month falls back to the default', async () => {
      expect((await remove('/monthly-incomes/2026-12')).status).toBe(204);

      const december = await data<ResolvedIncomeResponse>(await get('/income/2026-12'));

      expect(december.amounts).toEqual([
        { currency: 'USD', amount: '1200.00', source: 'default' },
        { currency: 'KHR', amount: '2000000', source: 'default' },
      ]);

      // Deleting again has nothing to delete, and says so rather than
      // pretending it worked.
      expect((await remove('/monthly-incomes/2026-12')).status).toBe(404);
    });

    it('reports no income at all in a currency the user does not earn in', async () => {
      await put('/income-settings', {
        mode: 'monthly',
        payday: 25,
        defaults: [{ currency: 'KHR', amount: '2000000' }],
      });

      const resolved = await data<ResolvedIncomeResponse>(await get('/income/2026-11'));

      // USD is absent, not zero. A report shows no USD block at all rather than
      // "$0.00 of $0.00 spent", which would read like a bug.
      expect(resolved.amounts).toEqual([{ currency: 'KHR', amount: '2000000', source: 'default' }]);

      await put('/income-settings', {
        mode: 'fixed',
        payday: 25,
        defaults: [
          { currency: 'USD', amount: '1200.00' },
          { currency: 'KHR', amount: '2000000' },
        ],
      });
    });

    it('still finds an override for a currency with no default behind it', async () => {
      await put('/income-settings', {
        mode: 'monthly',
        payday: 25,
        defaults: [{ currency: 'KHR', amount: '2000000' }],
      });

      await put('/monthly-incomes/2026-10', {
        amounts: [{ currency: 'USD', amount: '800.00', note: null }],
      });

      const resolved = await data<ResolvedIncomeResponse>(await get('/income/2026-10'));

      expect(resolved.amounts).toEqual([
        { currency: 'USD', amount: '800.00', source: 'override' },
        { currency: 'KHR', amount: '2000000', source: 'default' },
      ]);

      await remove('/monthly-incomes/2026-10');
      await put('/income-settings', {
        mode: 'fixed',
        payday: 25,
        defaults: [
          { currency: 'USD', amount: '1200.00' },
          { currency: 'KHR', amount: '2000000' },
        ],
      });
    });

    it('treats an overridden zero as a real answer, not as absent', async () => {
      await put('/monthly-incomes/2026-09', {
        amounts: [{ currency: 'USD', amount: '0', note: 'Unpaid leave' }],
      });

      const resolved = await data<ResolvedIncomeResponse>(await get('/income/2026-09'));

      // "I earned nothing in dollars that month" has to beat the default, or
      // the report would show a salary the user did not receive.
      expect(resolved.amounts).toContainEqual({
        currency: 'USD',
        amount: '0.00',
        source: 'override',
      });

      await remove('/monthly-incomes/2026-09');
    });
  });

  describe('monthly overrides', () => {
    afterAll(async () => {
      for (const month of ['2026-01', '2026-06', '2027-01']) {
        await remove(`/monthly-incomes/${month}`);
      }
    });

    it('lists only the months of the year asked for', async () => {
      await put('/monthly-incomes/2026-01', {
        amounts: [{ currency: 'USD', amount: '1000.00', note: null }],
      });
      await put('/monthly-incomes/2026-06', {
        amounts: [{ currency: 'USD', amount: '1100.00', note: null }],
      });
      await put('/monthly-incomes/2027-01', {
        amounts: [{ currency: 'USD', amount: '1400.00', note: null }],
      });

      const response = await get('/monthly-incomes?year=2026');
      const body = await response.json<{
        data: MonthlyIncomeResponse[];
        meta: { total: number };
      }>();

      expect(body.data.map((month) => month.month)).toEqual(['2026-01', '2026-06']);
      expect(body.meta.total).toBe(2);
    });

    it('keeps a note per currency, because the stored row is per currency', async () => {
      const saved = await data<MonthlyIncomeResponse>(
        await put('/monthly-incomes/2026-06', {
          amounts: [
            { currency: 'USD', amount: '1100.00', note: 'Half a month of overtime' },
            { currency: 'KHR', amount: '2500000', note: 'Festival bonus' },
          ],
        }),
      );

      expect(saved.amounts).toEqual([
        { currency: 'USD', amount: '1100.00', note: 'Half a month of overtime' },
        { currency: 'KHR', amount: '2500000', note: 'Festival bonus' },
      ]);
    });

    it('replaces the month outright, so a currency left out falls back', async () => {
      await put('/monthly-incomes/2026-06', {
        amounts: [{ currency: 'USD', amount: '1150.00', note: null }],
      });

      const resolved = await data<ResolvedIncomeResponse>(await get('/income/2026-06'));

      expect(resolved.amounts).toEqual([
        { currency: 'USD', amount: '1150.00', source: 'override' },
        // The KHR override from the previous test is gone.
        { currency: 'KHR', amount: '2000000', source: 'default' },
      ]);
    });

    it('refuses an empty list, so DELETE is the only way to say "use the default"', async () => {
      const response = await put('/monthly-incomes/2026-06', { amounts: [] });

      expect(response.status).toBe(422);
    });

    it('refuses a month that is not a month', async () => {
      for (const month of ['2026-13', '2026', 'december', '2026-12-01']) {
        const response = await get(`/monthly-incomes/${month}`);
        expect(response.status, `${month} should be refused`).toBe(422);
      }
    });
  });

  describe('access', () => {
    it('needs a session on every income route', async () => {
      for (const [method, path] of [
        ['GET', '/income-settings'],
        ['PUT', '/income-settings'],
        ['GET', '/monthly-incomes'],
        ['GET', '/monthly-incomes/2026-12'],
        ['PUT', '/monthly-incomes/2026-12'],
        ['DELETE', '/monthly-incomes/2026-12'],
        ['GET', '/income/2026-12'],
      ] as const) {
        const response = await call(path, {
          method,
          ...(method === 'PUT' ? { body: {} } : {}),
        });

        expect(response.status, `${method} ${path}`).toBe(401);
      }
    });

    it('keeps one account out of another’s income', async () => {
      const other = await accounts.register('income-other');

      await put('/monthly-incomes/2026-08', {
        amounts: [{ currency: 'USD', amount: '9999.00', note: 'Mine' }],
      });

      // The other account's own settings and months, not ours. Row-level
      // security decides this, not a `where` clause in the service.
      const theirSettings = await data<IncomeSettingsResponse>(
        await call('/income-settings', { cookie: other.cookie }),
      );
      expect(theirSettings.defaults).toEqual([]);

      const theirMonth = await call('/monthly-incomes/2026-08', { cookie: other.cookie });
      expect(theirMonth.status).toBe(404);

      // And they cannot delete ours.
      const theirDelete = await call('/monthly-incomes/2026-08', {
        method: 'DELETE',
        cookie: other.cookie,
      });
      expect(theirDelete.status).toBe(404);

      // Ours is still there.
      expect((await get('/monthly-incomes/2026-08')).status).toBe(200);
      await remove('/monthly-incomes/2026-08');
    });
  });
});

describe.skipIf(hasDatabase)('income (skipped)', () => {
  it('needs TEST_DATABASE_URL to run', () => {
    expect(hasDatabase).toBe(false);
  });
});
