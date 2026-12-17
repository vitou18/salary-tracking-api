import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentMonthIn, todayIn } from '../src/lib/dates';
import { Accounts, call, data, hasDatabase, type Registered } from './helpers/api';
import type { CategoryResponse } from '../src/modules/categories/categories.schema';
import type { DashboardResponse } from '../src/modules/dashboard/dashboard.schema';
import type {
  Alert,
  AlertSettingsResponse,
  CurrentAlertsResponse,
} from '../src/modules/alerts/alerts.schema';

/**
 * PLAN 9.3: "each rule on and off; custom limit replaces auto".
 *
 * Each rule is pinned at its boundary, not just somewhere past it. The two
 * strict rules are checked at **exactly** the limit as well as over it, because
 * "spending exactly your budget is not over it" is the rule, and a test that
 * only spends 133.95 against 120.00 would pass just as happily against a
 * mistaken `>=`. The monthly threshold is checked at exactly its figure too,
 * for the opposite reason: it fires there on purpose.
 *
 * Three fixed months are built so nothing moves while the suite runs:
 *
 *   2026-08  food spending exactly equal to the food budget
 *   2026-09  spending exactly equal to 80 % of that month's income
 *   2026-10  food over its budget, and spending over 80 % of the income
 *
 * `DAILY_OVER` is the exception and has to use the current month: `spentToday`
 * is "0.00" in every other month by definition, so the rule cannot fire there.
 */

const TIMEZONE = 'Asia/Phnom_Penh';

const MONTH_LEVEL = '2026-08';
const MONTH_REACHED = '2026-09';
const MONTH_OVER = '2026-10';

/** Local noon, which is far enough from either midnight to be unambiguous. */
const noonOn = (month: string, day: string): string => `${month}-${day}T05:00:00.000Z`;

interface Settings {
  dailyLimitMode: 'auto' | 'custom';
  dailyLimitCustom: { currency: string; amount: string }[];
  notifyDailyOver: boolean;
  notifyCategoryOver: boolean;
  monthlyThresholdPct: number;
}

/** What a new account starts with, and the base every test states against. */
const DEFAULT_SETTINGS: Settings = {
  dailyLimitMode: 'auto',
  dailyLimitCustom: [],
  notifyDailyOver: true,
  notifyCategoryOver: true,
  monthlyThresholdPct: 80,
};

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('alerts', () => {
  let user: Registered;
  let food: CategoryResponse;
  let transport: CategoryResponse;

  beforeAll(async () => {
    user = await accounts.register('alerts');

    const categories = await data<CategoryResponse[]>(
      await call('/categories', { cookie: user.cookie }),
    );
    food = categories.find((category) => category.name === 'Food')!;
    transport = categories.find((category) => category.name === 'Transport')!;

    const expect200 = (label: string, response: Response): void => {
      if (response.status !== 200) throw new Error(`${label} -> ${response.status}`);
    };

    // $1,200 and 2,000,000៛ a month.
    expect200(
      'income settings',
      await call('/income-settings', {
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
      }),
    );

    // A $120 food budget: the figure the strict rule is tested either side of.
    expect200(
      'food budget',
      await call(`/categories/${food.id}`, {
        method: 'PATCH',
        cookie: user.cookie,
        body: { budget: { currency: 'USD', amount: '120.00' } },
      }),
    );

    // Two months earn $200 instead of $1,200, so the monthly threshold is a
    // figure this suite's spending can actually reach. Overriding the income is
    // the honest way to do that -- the alternative is logging hundreds of
    // dollars of fake spending to clear 80 % of $1,200.
    for (const month of [MONTH_REACHED, MONTH_OVER]) {
      expect200(
        `income override ${month}`,
        await call(`/monthly-incomes/${month}`, {
          method: 'PUT',
          cookie: user.cookie,
          body: { amounts: [{ currency: 'USD', amount: '200.00' }] },
        }),
      );
    }

    const rows = [
      // Exactly the budget, so CATEGORY_OVER must stay silent.
      { month: MONTH_LEVEL, day: '05', category: food.id, name: 'Groceries', amount: '120.00' },
      // Exactly 80 % of $200, so MONTHLY_THRESHOLD must fire. Transport, which
      // has no budget, so CATEGORY_OVER cannot muddy the assertion.
      { month: MONTH_REACHED, day: '10', category: transport.id, name: 'Fuel', amount: '160.00' },
      // Over both: food is 133.95 against 120.00, the month is 175.95 against
      // the 160.00 that 80 % of $200 comes to.
      { month: MONTH_OVER, day: '03', category: food.id, name: 'Groceries', amount: '95.40' },
      { month: MONTH_OVER, day: '11', category: food.id, name: 'Dinner out', amount: '38.55' },
      { month: MONTH_OVER, day: '14', category: transport.id, name: 'Fuel', amount: '42.00' },
    ];

    for (const row of rows) {
      const response = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: {
          categoryId: row.category,
          name: row.name,
          currency: 'USD',
          amount: row.amount,
          spentAt: noonOn(row.month, row.day),
        },
      });

      if (response.status !== 201) {
        throw new Error(`${row.name} ${row.month} -> ${response.status}: ${await response.text()}`);
      }
    }
  });

  afterAll(async () => {
    await accounts.cleanUp();
  });

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /** Replaces the whole settings row; every test states what it needs. */
  const setSettings = async (changes: Partial<Settings> = {}): Promise<AlertSettingsResponse> => {
    const response = await call('/alert-settings', {
      method: 'PUT',
      cookie: user.cookie,
      body: { ...DEFAULT_SETTINGS, ...changes },
    });

    if (response.status !== 200) {
      throw new Error(`alert settings -> ${response.status}: ${await response.text()}`);
    }

    return data<AlertSettingsResponse>(response);
  };

  const currentAlerts = async (month?: string): Promise<CurrentAlertsResponse> =>
    data<CurrentAlertsResponse>(
      await call(`/alerts/current${month === undefined ? '' : `?month=${month}`}`, {
        cookie: user.cookie,
      }),
    );

  const codesIn = (alerts: Alert[], code: Alert['code']): Alert[] =>
    alerts.filter((alert) => alert.code === code);

  const dashboard = async (month: string): Promise<DashboardResponse> =>
    data<DashboardResponse>(await call(`/dashboard?month=${month}`, { cookie: user.cookie }));

  // -------------------------------------------------------------------------
  // GET / PUT /alert-settings
  // -------------------------------------------------------------------------

  describe('the settings', () => {
    it('exists from the moment the account does', async () => {
      const fresh = await accounts.register('alert-defaults');
      const settings = await data<AlertSettingsResponse>(
        await call('/alert-settings', { cookie: fresh.cookie }),
      );

      // Register creates the row in the same transaction as the account, so a
      // brand-new user reads settings rather than a 404.
      expect(settings).toMatchObject({
        dailyLimitMode: 'auto',
        dailyLimitCustom: [],
        notifyDailyOver: true,
        notifyCategoryOver: true,
        monthlyThresholdPct: 80,
      });
      expect(Date.parse(settings.updatedAt)).not.toBeNaN();
    });

    it('replaces the whole row, so a currency left out is cleared', async () => {
      const both = await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [
          { currency: 'USD', amount: '40.00' },
          { currency: 'KHR', amount: '60000' },
        ],
      });
      expect(both.dailyLimitCustom).toEqual([
        { currency: 'USD', amount: '40.00' },
        { currency: 'KHR', amount: '60000' },
      ]);

      const usdOnly = await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '40.00' }],
      });
      expect(usdOnly.dailyLimitCustom).toEqual([{ currency: 'USD', amount: '40.00' }]);
    });

    it('reads back exactly what was written', async () => {
      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '25.50' }],
        notifyDailyOver: false,
        notifyCategoryOver: false,
        monthlyThresholdPct: 100,
      });

      const read = await data<AlertSettingsResponse>(
        await call('/alert-settings', { cookie: user.cookie }),
      );

      expect(read).toMatchObject({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '25.50' }],
        notifyDailyOver: false,
        notifyCategoryOver: false,
        monthlyThresholdPct: 100,
      });
    });

    it('refuses custom mode with no amounts', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: { ...DEFAULT_SETTINGS, dailyLimitMode: 'custom', dailyLimitCustom: [] },
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { field: string }[] } }>();
      expect(body.error.details[0]?.field).toBe('dailyLimitCustom');
    });

    it('refuses a percentage that is not one of the four', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: { ...DEFAULT_SETTINGS, monthlyThresholdPct: 75 },
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('50, 80, 90, 100');
    });

    it('refuses a limit of zero, because every purchase would pass it', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: {
          ...DEFAULT_SETTINGS,
          dailyLimitMode: 'custom',
          dailyLimitCustom: [{ currency: 'USD', amount: '0.00' }],
        },
      });

      expect(response.status).toBe(422);
    });

    it('refuses a fraction of a riel', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: {
          ...DEFAULT_SETTINGS,
          dailyLimitMode: 'custom',
          dailyLimitCustom: [{ currency: 'KHR', amount: '60000.50' }],
        },
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('riel');
    });

    it('refuses the same currency twice', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: {
          ...DEFAULT_SETTINGS,
          dailyLimitMode: 'custom',
          dailyLimitCustom: [
            { currency: 'USD', amount: '40.00' },
            { currency: 'USD', amount: '50.00' },
          ],
        },
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('appears twice');
    });

    it('refuses an unknown field rather than ignoring it', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        body: { ...DEFAULT_SETTINGS, notifyEverything: true },
      });

      expect(response.status).toBe(422);
    });

    it('needs the CSRF header', async () => {
      const response = await call('/alert-settings', {
        method: 'PUT',
        cookie: user.cookie,
        omitCsrf: true,
        body: DEFAULT_SETTINGS,
      });

      expect(response.status).toBe(403);
    });

    it('needs a session', async () => {
      expect((await call('/alert-settings')).status).toBe(401);
      expect(
        (await call('/alert-settings', { method: 'PUT', body: DEFAULT_SETTINGS })).status,
      ).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // CATEGORY_OVER
  // -------------------------------------------------------------------------

  describe('CATEGORY_OVER', () => {
    it('fires when a category passes its budget', async () => {
      await setSettings();
      const [alert, ...rest] = codesIn((await currentAlerts(MONTH_OVER)).alerts, 'CATEGORY_OVER');

      expect(rest).toEqual([]);
      expect(alert).toMatchObject({
        code: 'CATEGORY_OVER',
        currency: 'USD',
        limit: '120.00',
        actual: '133.95',
        categoryId: food.id,
        categoryName: 'Food',
        thresholdPct: null,
      });
    });

    it('stays silent at exactly the budget', async () => {
      await setSettings();
      const alerts = await currentAlerts(MONTH_LEVEL);

      // $120.00 of a $120.00 budget has not passed it. An alert here would be
      // the kind people learn to ignore, and then miss the one that matters.
      expect(codesIn(alerts.alerts, 'CATEGORY_OVER')).toEqual([]);
    });

    it('goes away when switched off, without changing the figures', async () => {
      await setSettings({ notifyCategoryOver: false });

      expect(codesIn((await currentAlerts(MONTH_OVER)).alerts, 'CATEGORY_OVER')).toEqual([]);

      // The alert is gone; the fact is not. The UI can still colour the bar.
      const usd = (await dashboard(MONTH_OVER)).currencies.find(
        (block) => block.currency === 'USD',
      )!;
      const foodBlock = usd.byCategory.find((entry) => entry.categoryId === food.id)!;
      expect(foodBlock).toMatchObject({ amount: '133.95', budget: '120.00', overBudget: true });
    });

    it('ignores a budget held in another currency', async () => {
      await setSettings();
      const alerts = await currentAlerts(MONTH_OVER);

      // The food budget is in dollars, so it says nothing about riel and cannot
      // raise a KHR alert.
      expect(codesIn(alerts.alerts, 'CATEGORY_OVER').map((alert) => alert.currency)).toEqual([
        'USD',
      ]);
    });
  });

  // -------------------------------------------------------------------------
  // MONTHLY_THRESHOLD
  // -------------------------------------------------------------------------

  describe('MONTHLY_THRESHOLD', () => {
    it('fires at exactly the threshold, on purpose', async () => {
      await setSettings({ monthlyThresholdPct: 80 });
      const [alert] = codesIn((await currentAlerts(MONTH_REACHED)).alerts, 'MONTHLY_THRESHOLD');

      // 80 % of $200 is $160.00, and $160.00 was spent. This rule warns BEFORE
      // the money is gone, so "reached" is the point of it.
      expect(alert).toMatchObject({
        code: 'MONTHLY_THRESHOLD',
        currency: 'USD',
        limit: '160.00',
        actual: '160.00',
        thresholdPct: 80,
        categoryId: null,
        categoryName: null,
      });
    });

    it('is switched by the percentage, not a flag', async () => {
      // $175.95 spent of $200 earned, so the month sits between 80 % and 90 %.
      await setSettings({ monthlyThresholdPct: 50 });
      expect(codesIn((await currentAlerts(MONTH_OVER)).alerts, 'MONTHLY_THRESHOLD')).toHaveLength(
        1,
      );

      await setSettings({ monthlyThresholdPct: 80 });
      expect(codesIn((await currentAlerts(MONTH_OVER)).alerts, 'MONTHLY_THRESHOLD')).toHaveLength(
        1,
      );

      await setSettings({ monthlyThresholdPct: 90 });
      expect(codesIn((await currentAlerts(MONTH_OVER)).alerts, 'MONTHLY_THRESHOLD')).toEqual([]);

      await setSettings({ monthlyThresholdPct: 100 });
      expect(codesIn((await currentAlerts(MONTH_OVER)).alerts, 'MONTHLY_THRESHOLD')).toEqual([]);
    });

    it('reports the threshold in each currency separately', async () => {
      await setSettings({ monthlyThresholdPct: 50 });
      const alerts = codesIn((await currentAlerts(MONTH_OVER)).alerts, 'MONTHLY_THRESHOLD');

      // 2,000,000៛ earned and nothing spent in riel, so only the dollar side
      // trips. The two are never added together to reach a threshold.
      expect(alerts.map((alert) => alert.currency)).toEqual(['USD']);
      expect(alerts[0]?.limit).toBe('100.00');
    });

    it('does not fire in a currency with no income', async () => {
      // A fresh account: no income recorded at all, but real spending. This
      // user cannot be tested on the shared fixture, whose defaults give every
      // currency an income.
      const broke = await accounts.register('alert-no-income');
      const categories = await data<CategoryResponse[]>(
        await call('/categories', { cookie: broke.cookie }),
      );
      const theirFood = categories.find((category) => category.name === 'Food')!;

      const spend = await call('/expenses', {
        method: 'POST',
        cookie: broke.cookie,
        body: {
          categoryId: theirFood.id,
          name: 'Market',
          currency: 'KHR',
          amount: '82000',
        },
      });
      expect(spend.status).toBe(201);

      await call('/alert-settings', {
        method: 'PUT',
        cookie: broke.cookie,
        body: { ...DEFAULT_SETTINGS, monthlyThresholdPct: 50 },
      });

      const alerts = await data<CurrentAlertsResponse>(
        await call('/alerts/current', { cookie: broke.cookie }),
      );

      // 50 % of nothing is nothing, and a threshold of nothing would fire on the
      // first riel spent -- the opposite of useful. No income, no threshold.
      expect(codesIn(alerts.alerts, 'MONTHLY_THRESHOLD')).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // DAILY_OVER, and the custom limit
  // -------------------------------------------------------------------------

  describe('DAILY_OVER and the daily limit', () => {
    const thisMonth = currentMonthIn(TIMEZONE);
    let spentTodayId: string;

    beforeAll(async () => {
      // $50 today, against an automatic limit of ⌊1200 / daysInMonth⌋ -- well
      // under $50 in any month -- so the rule has something to fire on.
      const response = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: {
          categoryId: transport.id,
          name: 'Airport taxi',
          currency: 'USD',
          amount: '50.00',
        },
      });

      if (response.status !== 201) {
        throw new Error(`today's expense -> ${response.status}: ${await response.text()}`);
      }

      spentTodayId = (await response.json<{ data: { id: string } }>()).data.id;
    });

    afterAll(async () => {
      await call(`/expenses/${spentTodayId}`, { method: 'DELETE', cookie: user.cookie });
    });

    it('fires when today passes the limit', async () => {
      await setSettings();
      const alerts = await currentAlerts();

      expect(alerts.month).toBe(thisMonth);
      expect(alerts.today).toBe(todayIn(TIMEZONE));
      expect(alerts.isCurrentMonth).toBe(true);

      const [alert] = codesIn(alerts.alerts, 'DAILY_OVER');
      expect(alert).toMatchObject({
        code: 'DAILY_OVER',
        currency: 'USD',
        actual: '50.00',
        categoryId: null,
        thresholdPct: null,
      });
    });

    it('goes away when switched off', async () => {
      await setSettings({ notifyDailyOver: false });
      expect(codesIn((await currentAlerts()).alerts, 'DAILY_OVER')).toEqual([]);

      // Switched back on, it returns -- nothing was stored either way.
      await setSettings({ notifyDailyOver: true });
      expect(codesIn((await currentAlerts()).alerts, 'DAILY_OVER')).toHaveLength(1);
    });

    it('cannot fire for a month that is not the current one', async () => {
      await setSettings();
      const past = await currentAlerts(MONTH_OVER);

      // There is no "today" inside a month that is over, so spentToday is 0.00
      // and the rule has nothing to compare. isCurrentMonth says so outright,
      // rather than leaving a client to guess why the alert is absent.
      expect(past.isCurrentMonth).toBe(false);
      expect(codesIn(past.alerts, 'DAILY_OVER')).toEqual([]);
    });

    it('replaces the automatic limit rather than capping it', async () => {
      // PLAN 9.3. Auto on a 31-day month is ⌊1200 / 31⌋ = 38.70.
      await setSettings();
      const auto = (await dashboard(MONTH_LEVEL)).currencies.find(
        (block) => block.currency === 'USD',
      )!;
      expect(auto.dailyLimit).toBe('38.70');

      // Custom is the figure given, full stop -- higher than the automatic one
      // here, which is the case that proves it replaces rather than caps.
      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '40.00' }],
      });
      const custom = (await dashboard(MONTH_LEVEL)).currencies.find(
        (block) => block.currency === 'USD',
      )!;
      expect(custom.dailyLimit).toBe('40.00');
    });

    it('leaves a currency with no custom figure without a limit', async () => {
      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '40.00' }],
      });

      const khr = (await dashboard(MONTH_LEVEL)).currencies.find(
        (block) => block.currency === 'KHR',
      )!;

      // Not the automatic figure, and not zero: in custom mode a currency the
      // user set nothing for has no limit, and so can never be over one.
      expect(khr.dailyLimit).toBeNull();
    });

    it('judges today against the custom figure', async () => {
      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '60.00' }],
      });

      // $50 today against a $60 limit is not over it.
      expect(codesIn((await currentAlerts()).alerts, 'DAILY_OVER')).toEqual([]);

      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '49.99' }],
      });

      const [alert] = codesIn((await currentAlerts()).alerts, 'DAILY_OVER');
      expect(alert).toMatchObject({ limit: '49.99', actual: '50.00' });
    });

    it('stays silent at exactly the limit', async () => {
      await setSettings({
        dailyLimitMode: 'custom',
        dailyLimitCustom: [{ currency: 'USD', amount: '50.00' }],
      });

      expect(codesIn((await currentAlerts()).alerts, 'DAILY_OVER')).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // One evaluator, two endpoints
  // -------------------------------------------------------------------------

  describe('the dashboard and /alerts/current', () => {
    it('return the same alerts for the same month', async () => {
      await setSettings();

      const [fromAlerts, fromDashboard] = await Promise.all([
        currentAlerts(MONTH_OVER),
        dashboard(MONTH_OVER),
      ]);

      // Not "both have a CATEGORY_OVER" -- the same list, element for element.
      // They call one evaluator over one set of figures; if this ever diverges,
      // a banner and the screen behind it are disagreeing in front of a user.
      expect(fromAlerts.alerts).toEqual(fromDashboard.alerts);
      expect(fromAlerts.month).toBe(fromDashboard.month);
      expect(fromAlerts.today).toBe(fromDashboard.today);
      expect(fromAlerts.isCurrentMonth).toBe(fromDashboard.isCurrentMonth);
    });

    it('agree after the settings change', async () => {
      await setSettings({ notifyCategoryOver: false, monthlyThresholdPct: 100 });

      const [fromAlerts, fromDashboard] = await Promise.all([
        currentAlerts(MONTH_OVER),
        dashboard(MONTH_OVER),
      ]);

      expect(fromAlerts.alerts).toEqual(fromDashboard.alerts);
      expect(fromAlerts.alerts).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // The request itself
  // -------------------------------------------------------------------------

  describe('the request', () => {
    it('defaults to the month the user is in', async () => {
      await setSettings();
      expect((await currentAlerts()).month).toBe(currentMonthIn(TIMEZONE));
    });

    it('refuses a month that does not exist', async () => {
      const response = await call('/alerts/current?month=2026-13', { cookie: user.cookie });
      expect(response.status).toBe(422);
    });

    it('refuses an unknown parameter rather than ignoring it', async () => {
      const response = await call('/alerts/current?moth=2026-12', { cookie: user.cookie });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { field: string }[] } }>();
      expect(body.error.details[0]?.field).toBe('(query)');
    });

    it('needs a session', async () => {
      expect((await call('/alerts/current')).status).toBe(401);
    });

    it('carries figures, never sentences', async () => {
      await setSettings();
      const alerts = await currentAlerts(MONTH_OVER);

      // A profile has a language; the API has no business choosing Khmer
      // phrasing. If a `message` ever appears here, the UI will start showing
      // whichever language the server happened to pick.
      for (const alert of alerts.alerts) {
        expect(Object.keys(alert).sort()).toEqual([
          'actual',
          'categoryId',
          'categoryName',
          'code',
          'currency',
          'limit',
          'thresholdPct',
        ]);
      }
      expect(alerts.alerts.length).toBeGreaterThan(0);
    });
  });
});
