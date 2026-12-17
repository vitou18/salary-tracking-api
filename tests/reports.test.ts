import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentMonthIn } from '../src/lib/dates';
import { Accounts, call, data, hasDatabase, type Registered } from './helpers/api';
import type { CategoryResponse } from '../src/modules/categories/categories.schema';
import type { ExpenseResponse } from '../src/modules/expenses/expenses.schema';
import type { HistoryResponse, MonthlyReportResponse } from '../src/modules/reports/reports.schema';

/**
 * PLAN 8.3: "search finds 'coffee'; filters and totals agree; CSV opens in
 * LibreOffice".
 *
 * The middle one is the real test, and it is checked the only way that means
 * anything: the report's totals are compared against what `GET /expenses`
 * returns for the same filters. Those two go through different code -- a
 * Postgres aggregate on one side, a filtered list on the other -- so agreement
 * between them is evidence, where a test comparing the report with arithmetic
 * written in this file would only prove the file agrees with itself.
 *
 * "CSV opens in LibreOffice" cannot be asserted from here, so it is split: the
 * writer's three hazards (formula injection, the byte-order mark, quoting) are
 * pinned in tests/csv.test.ts, and what this file checks is that the endpoint
 * emits the right columns, headers and rows.
 */

/** Two months of history, both wholly in the past so the figures never move. */
const THIS_MONTH = '2026-09';
const LAST_MONTH = '2026-08';

/** U+FEFF, built from its code point so no invisible character sits in this file. */
const BOM = String.fromCodePoint(0xfeff);

/** The CSV body without its byte-order mark, as lines. */
const csvLines = (csv: string): string[] =>
  (csv.startsWith(BOM) ? csv.slice(1) : csv).trimEnd().split('\r\n');

const noonOn = (month: string, day: string): string => `${month}-${day}T05:00:00.000Z`;

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('reports', () => {
  let user: Registered;
  let food: CategoryResponse;
  let transport: CategoryResponse;
  let hobbies: CategoryResponse;

  beforeAll(async () => {
    user = await accounts.register('reports');

    const categories = await data<CategoryResponse[]>(
      await call('/categories', { cookie: user.cookie }),
    );
    food = categories.find((category) => category.name === 'Food')!;
    transport = categories.find((category) => category.name === 'Transport')!;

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
    });

    await call(`/categories/${food.id}`, {
      method: 'PATCH',
      cookie: user.cookie,
      body: { budget: { currency: 'USD', amount: '120.00' } },
    });

    // A category used last month and then abandoned, so the comparison has a
    // row that exists in only one of the two months.
    hobbies = await data<CategoryResponse>(
      await call('/categories', {
        method: 'POST',
        cookie: user.cookie,
        body: { name: 'Hobbies', color: '#84cc16' },
      }),
    );

    const rows = [
      // Last month.
      {
        month: LAST_MONTH,
        day: '04',
        categoryId: food.id,
        name: 'Coffee beans',
        currency: 'USD',
        amount: '18.00',
      },
      {
        month: LAST_MONTH,
        day: '12',
        categoryId: food.id,
        name: 'Groceries',
        currency: 'USD',
        amount: '82.00',
      },
      {
        month: LAST_MONTH,
        day: '19',
        categoryId: hobbies.id,
        name: 'Guitar strings',
        currency: 'USD',
        amount: '25.00',
      },
      {
        month: LAST_MONTH,
        day: '22',
        categoryId: transport.id,
        name: 'Tuk-tuk',
        currency: 'KHR',
        amount: '30000',
      },
      // This month.
      {
        month: THIS_MONTH,
        day: '03',
        categoryId: food.id,
        name: 'Coffee at the corner',
        currency: 'USD',
        amount: '2.50',
      },
      {
        month: THIS_MONTH,
        day: '03',
        categoryId: food.id,
        name: 'Groceries',
        currency: 'USD',
        amount: '95.40',
      },
      {
        month: THIS_MONTH,
        day: '11',
        categoryId: food.id,
        name: 'Dinner, with "friends"',
        currency: 'USD',
        amount: '38.55',
      },
      {
        month: THIS_MONTH,
        day: '14',
        categoryId: transport.id,
        name: 'Fuel',
        currency: 'USD',
        amount: '42.00',
      },
      {
        month: THIS_MONTH,
        day: '05',
        categoryId: food.id,
        name: 'Market',
        currency: 'KHR',
        amount: '82000',
      },
      {
        month: THIS_MONTH,
        day: '09',
        categoryId: transport.id,
        name: 'Tuk-tuk',
        currency: 'KHR',
        amount: '40000',
      },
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
          spentAt: noonOn(row.month, row.day),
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

  const get = (path: string): Promise<Response> => call(path, { cookie: user.cookie });

  const monthly = async (query = `?month=${THIS_MONTH}`): Promise<MonthlyReportResponse> =>
    data<MonthlyReportResponse>(await get(`/reports/monthly${query}`));

  const block = (
    report: MonthlyReportResponse,
    currency: 'USD' | 'KHR',
  ): MonthlyReportResponse['currencies'][number] => {
    const found = report.currencies.find((entry) => entry.currency === currency);
    if (!found) throw new Error(`no ${currency} block`);
    return found;
  };

  /** What `GET /expenses` says, for the same filters. The independent answer. */
  const listed = async (query: string): Promise<{ rows: ExpenseResponse[]; total: number }> => {
    const response = await get(`/expenses${query}`);
    if (!response.ok) throw new Error(`GET /expenses${query} -> ${response.status}`);
    const body = await response.json<{ data: ExpenseResponse[]; meta: { total: number } }>();
    return { rows: body.data, total: body.meta.total };
  };

  const sum = (rows: ExpenseResponse[]): number =>
    rows.reduce((total, row) => total + Math.round(Number(row.amount) * 100), 0);

  // -------------------------------------------------------------------------
  // PLAN 8.3: filters and totals agree
  // -------------------------------------------------------------------------

  describe('the totals agree with the list', () => {
    it('matches GET /expenses for the month, per currency', async () => {
      const report = await monthly();

      for (const currency of ['USD', 'KHR'] as const) {
        const fromList = await listed(`?month=${THIS_MONTH}&currency=${currency}&pageSize=100`);
        const fromReport = block(report, currency);

        expect(fromReport.expenseCount).toBe(fromList.total);
        expect(Math.round(Number(fromReport.spent) * 100)).toBe(sum(fromList.rows));
      }
    });

    it('matches GET /expenses per category', async () => {
      const usd = block(await monthly(), 'USD');

      for (const category of usd.byCategory) {
        if (Number(category.amount) === 0) continue;

        const fromList = await listed(
          `?month=${THIS_MONTH}&currency=USD&categoryId=${category.categoryId}&pageSize=100`,
        );

        expect(category.count).toBe(fromList.total);
        expect(Math.round(Number(category.amount) * 100)).toBe(sum(fromList.rows));
      }
    });

    it('matches the dashboard, which reads the same function', async () => {
      const report = await monthly();
      const dashboard = await data<{
        currencies: { currency: string; spent: string; income: string | null }[];
      }>(await get(`/dashboard?month=${THIS_MONTH}`));

      for (const entry of dashboard.currencies) {
        const fromReport = block(report, entry.currency as 'USD' | 'KHR');
        expect(fromReport.spent).toBe(entry.spent);
        expect(fromReport.income).toBe(entry.income);
      }
    });

    it('adds the daily series back up to the month total', async () => {
      const usd = block(await monthly(), 'USD');

      const fromDays = usd.byDay.reduce(
        (total, day) => total + Math.round(Number(day.amount) * 100),
        0,
      );

      expect(fromDays).toBe(Math.round(Number(usd.spent) * 100));
    });

    it('adds the categories back up to the month total', async () => {
      const usd = block(await monthly(), 'USD');

      const fromCategories = usd.byCategory.reduce(
        (total, category) => total + Math.round(Number(category.amount) * 100),
        0,
      );

      expect(fromCategories).toBe(Math.round(Number(usd.spent) * 100));
    });
  });

  // -------------------------------------------------------------------------
  // PLAN 8.3: search finds "coffee"
  // -------------------------------------------------------------------------

  describe('search finds coffee', () => {
    it('finds it in the list, case-insensitively and mid-name', async () => {
      const found = await listed('?q=coffee&pageSize=100');

      expect(found.rows.map((row) => row.name).sort()).toEqual([
        'Coffee at the corner',
        'Coffee beans',
      ]);

      // Both months, since no month was given.
      expect(found.total).toBe(2);
    });

    it('finds it in the export, which takes the same filters', async () => {
      const response = await get('/reports/export?q=coffee');
      expect(response.status).toBe(200);

      const csv = await response.text();
      expect(csv).toContain('Coffee at the corner');
      expect(csv).toContain('Coffee beans');
      expect(csv).not.toContain('Groceries');

      // Header plus two rows, oldest first.
      const lines = csvLines(csv);
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain('Coffee beans');
      expect(lines[2]).toContain('Coffee at the corner');
    });

    it('agrees with the list on what matched', async () => {
      const fromList = await listed(`?month=${THIS_MONTH}&q=coffee&pageSize=100`);
      const csv = await (await get(`/reports/export?month=${THIS_MONTH}&q=coffee`)).text();
      const rows = csvLines(csv).slice(1);

      expect(rows).toHaveLength(fromList.total);
    });
  });

  // -------------------------------------------------------------------------
  // The monthly report's own shape
  // -------------------------------------------------------------------------

  describe('the daily series', () => {
    it('covers every day of the month, in order, with no gaps', async () => {
      const report = await monthly();
      const usd = block(report, 'USD');

      // September has 30 days.
      expect(report.daysInMonth).toBe(30);
      expect(usd.byDay).toHaveLength(30);
      expect(usd.byDay[0]?.date).toBe(`${THIS_MONTH}-01`);
      expect(usd.byDay[29]?.date).toBe(`${THIS_MONTH}-30`);

      // A day with nothing spent is present and zero, not absent.
      const second = usd.byDay.find((day) => day.date === `${THIS_MONTH}-02`)!;
      expect(second.amount).toBe('0.00');
      expect(second.count).toBe(0);
      expect(second.overLimit).toBe(false);
    });

    it('marks the days that went over the limit', async () => {
      const usd = block(await monthly(), 'USD');

      // 1200 / 30 = 40.00. The 3rd is 2.50 + 95.40 = 97.90, over it; the 14th
      // is 42.00, just over; the 11th is 38.55, under.
      expect(usd.dailyLimit).toBe('40.00');

      const on = (day: string) => usd.byDay.find((entry) => entry.date === `${THIS_MONTH}-${day}`)!;

      expect(on('03').amount).toBe('97.90');
      expect(on('03').overLimit).toBe(true);
      expect(on('14').amount).toBe('42.00');
      expect(on('14').overLimit).toBe(true);
      expect(on('11').amount).toBe('38.55');
      expect(on('11').overLimit).toBe(false);
    });
  });

  describe('each category against last month', () => {
    it('sets this month beside last, with the difference', async () => {
      const report = await monthly();
      expect(report.previousMonth).toBe(LAST_MONTH);

      const usd = block(report, 'USD');
      const foodRow = usd.byCategory.find((entry) => entry.categoryId === food.id)!;

      // 2.50 + 95.40 + 38.55 = 136.45 this month; 18.00 + 82.00 = 100.00 last.
      expect(foodRow.amount).toBe('136.45');
      expect(foodRow.previousAmount).toBe('100.00');
      expect(foodRow.change).toBe('36.45');
      expect(foodRow.changePct).toBe(36);
      expect(foodRow.budget).toBe('120.00');
      expect(foodRow.overBudget).toBe(true);
    });

    it('keeps a category that was spent last month and not this one', async () => {
      const usd = block(await monthly(), 'USD');
      const abandoned = usd.byCategory.find((entry) => entry.categoryId === hobbies.id);

      // The row somebody opens a comparison to find: it would be missing if the
      // list were built from this month alone.
      expect(abandoned).toBeDefined();
      expect(abandoned?.amount).toBe('0.00');
      expect(abandoned?.previousAmount).toBe('25.00');
      expect(abandoned?.change).toBe('-25.00');
      expect(abandoned?.changePct).toBe(-100);
    });

    it('reports no percentage when last month was nothing', async () => {
      const usd = block(await monthly(), 'USD');
      const transportRow = usd.byCategory.find((entry) => entry.categoryId === transport.id)!;

      // Transport was riel-only last month, so in dollars it is up from zero --
      // which has no percentage. Null, not 100 and not infinity.
      expect(transportRow.amount).toBe('42.00');
      expect(transportRow.previousAmount).toBe('0.00');
      expect(transportRow.change).toBe('42.00');
      expect(transportRow.changePct).toBeNull();
    });

    it('sorts by this month, largest first', async () => {
      const usd = block(await monthly(), 'USD');
      const amounts = usd.byCategory.map((entry) => Number(entry.amount));

      expect([...amounts].sort((a, b) => b - a)).toEqual(amounts);
    });
  });

  // -------------------------------------------------------------------------
  // History
  // -------------------------------------------------------------------------

  describe('history', () => {
    it('returns six months by default, oldest first', async () => {
      const history = await data<HistoryResponse>(await get('/reports/history'));

      expect(history.months).toHaveLength(6);
      expect(history.months[5]).toBe(currentMonthIn('Asia/Phnom_Penh'));
      expect([...history.months].sort()).toEqual(history.months);
    });

    it('gives one entry per month, in the same order, with no gaps', async () => {
      const history = await data<HistoryResponse>(
        await get(`/reports/history?months=3&endingWith=${THIS_MONTH}`),
      );

      expect(history.months).toEqual(['2026-07', '2026-08', '2026-09']);

      for (const currency of history.currencies) {
        expect(currency.months.map((entry) => entry.month)).toEqual(history.months);
      }
    });

    it('agrees with the monthly report for the same month', async () => {
      const history = await data<HistoryResponse>(
        await get(`/reports/history?months=2&endingWith=${THIS_MONTH}`),
      );
      const report = await monthly();

      for (const currency of history.currencies) {
        const fromHistory = currency.months.find((entry) => entry.month === THIS_MONTH)!;
        const fromReport = block(report, currency.currency);

        expect(fromHistory.spent).toBe(fromReport.spent);
        expect(fromHistory.income).toBe(fromReport.income);
        expect(fromHistory.expenseCount).toBe(fromReport.expenseCount);
      }
    });

    it('reports a month with nothing spent as zero, not as missing', async () => {
      const history = await data<HistoryResponse>(
        await get(`/reports/history?months=3&endingWith=${THIS_MONTH}`),
      );
      const usd = history.currencies.find((entry) => entry.currency === 'USD')!;
      const july = usd.months.find((entry) => entry.month === '2026-07')!;

      expect(july.spent).toBe('0.00');
      expect(july.income).toBe('1200.00');
      expect(july.remaining).toBe('1200.00');
      expect(july.expenseCount).toBe(0);
    });

    it('refuses more months than it offers', async () => {
      expect((await get('/reports/history?months=25')).status).toBe(422);
      expect((await get('/reports/history?months=0')).status).toBe(422);
    });
  });

  // -------------------------------------------------------------------------
  // The export
  // -------------------------------------------------------------------------

  describe('the export', () => {
    it('is a CSV download with the documented columns', async () => {
      const response = await get(`/reports/export?month=${THIS_MONTH}`);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/csv');
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="salary-tracking-${THIS_MONTH}.csv"`,
      );
      expect(response.headers.get('cache-control')).toContain('no-store');

      // The bytes, not `text()`: the fetch spec's UTF-8 decode strips a leading
      // byte-order mark, so reading the body as a string cannot tell whether one
      // was sent. A spreadsheet sees the bytes.
      const bytes = new Uint8Array(await response.clone().arrayBuffer());
      expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);

      const lines = csvLines(await response.text());
      expect(lines[0]).toBe(
        'date,time,category,name,payment_method,note,amount_usd,amount_khr,recurring',
      );
      // Six expenses this month.
      expect(lines).toHaveLength(7);
    });

    it('reads the date and the time off the same clock', async () => {
      const csv = await (await get(`/reports/export?month=${THIS_MONTH}`)).text();
      const rows = csvLines(csv).slice(1);

      // Every expense was logged at 05:00Z, which is noon in Phnom Penh. A `time`
      // of 05:00 beside a local `date` would be two columns in two timezones.
      for (const row of rows) {
        const [date, time] = row.split(',');
        expect(time).toBe('12:00');
        expect(date).toMatch(new RegExp(`^${THIS_MONTH}-\\d\\d$`));
      }
    });

    it('puts each currency in its own column, so a total cannot mix them', async () => {
      const csv = await (await get(`/reports/export?month=${THIS_MONTH}`)).text();
      const lines = csvLines(csv).slice(1);

      let usdCells = 0;
      let khrCells = 0;

      for (const line of lines) {
        // The last three cells are amount_usd, amount_khr, recurring -- and no
        // amount contains a comma, so splitting from the right is safe here.
        const cells = line.split(',');
        const khr = cells[cells.length - 2] ?? '';
        const usd = cells[cells.length - 3] ?? '';

        // Exactly one of the two is filled on every row.
        expect(usd === '' ? khr !== '' : khr === '').toBe(true);
        if (usd !== '') usdCells += 1;
        if (khr !== '') khrCells += 1;
      }

      expect(usdCells).toBe(4);
      expect(khrCells).toBe(2);
    });

    it('quotes a name containing a comma or a quote', async () => {
      const csv = await (await get(`/reports/export?month=${THIS_MONTH}&q=friends`)).text();

      // Stored as: Dinner, with "friends"
      expect(csv).toContain('"Dinner, with ""friends"""');
    });

    it('defuses a name a spreadsheet would run', async () => {
      const attack = '=HYPERLINK("http://evil.example","Click")';

      const created = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: {
          categoryId: food.id,
          name: attack,
          currency: 'USD',
          amount: '1.00',
          spentAt: noonOn(THIS_MONTH, '20'),
        },
      });
      expect(created.status).toBe(201);
      const id = (await created.json<{ data: { id: string } }>()).data.id;

      const csv = await (await get(`/reports/export?month=${THIS_MONTH}`)).text();

      // Present, and prefixed so the spreadsheet shows it rather than runs it.
      expect(csv).toContain("'=HYPERLINK");
      expect(csv).not.toContain(',=HYPERLINK');

      await call(`/expenses/${id}`, { method: 'DELETE', cookie: user.cookie });
    });

    it('exports everything when no month is given', async () => {
      const csv = await (await get('/reports/export')).text();
      const lines = csvLines(csv);

      // Ten expenses across both months, plus the header.
      expect(lines).toHaveLength(11);
      expect((await get('/reports/export')).headers.get('content-disposition')).toBe(
        'attachment; filename="salary-tracking-all.csv"',
      );
    });

    it('refuses a format it does not write', async () => {
      expect((await get('/reports/export?format=xlsx')).status).toBe(422);
    });

    it('refuses an unknown filter rather than ignoring it', async () => {
      expect((await get('/reports/export?moth=2026-09')).status).toBe(422);
    });
  });

  describe('the requests themselves', () => {
    it('refuse a month that is not a month', async () => {
      expect((await get('/reports/monthly?month=2026-13')).status).toBe(422);
      expect((await get('/reports/history?endingWith=nope')).status).toBe(422);
    });

    it('need a session', async () => {
      expect((await call('/reports/monthly')).status).toBe(401);
      expect((await call('/reports/history')).status).toBe(401);
      expect((await call('/reports/export')).status).toBe(401);
    });

    it('show another account nothing of this one', async () => {
      const stranger = await accounts.register('reports-stranger');

      const report = await data<MonthlyReportResponse>(
        await call(`/reports/monthly?month=${THIS_MONTH}`, { cookie: stranger.cookie }),
      );
      expect(report.currencies).toEqual([]);

      const csv = await (
        await call(`/reports/export?month=${THIS_MONTH}`, { cookie: stranger.cookie })
      ).text();
      // The header, and nothing else.
      expect(csvLines(csv)).toHaveLength(1);
    });
  });
});
