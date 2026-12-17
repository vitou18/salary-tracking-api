import { describe, expect, it } from 'vitest';
import {
  compareAmounts,
  divideAmount,
  fromHundredths,
  percentOfAmount,
  subtractAmounts,
  toHundredths,
} from '../src/lib/money';
import {
  evaluateAlerts,
  type AlertInput,
  type AlertSettings,
} from '../src/modules/alerts/alerts.service';

/**
 * The dashboard's arithmetic and its alert rules, with no database in the way.
 *
 * PLAN 7.3 asks that the numbers match the database for the demo month, and
 * tests/dashboard.test.ts does exactly that. This file is the other half: the
 * cases a real month does not happen to contain -- overspending, a currency
 * with no income, a threshold landing exactly on its figure, a month with no
 * days left. Those are the ones worth pinning down, because each is a decision
 * rather than a calculation.
 */

const SETTINGS: AlertSettings = {
  dailyLimitMode: 'auto',
  dailyLimitCustom: { USD: null, KHR: null },
  notifyDailyOver: true,
  notifyCategoryOver: true,
  monthlyThresholdPct: 80,
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
};

function input(overrides: Partial<AlertInput> = {}): AlertInput {
  return {
    currency: 'USD',
    income: '1200.00',
    spent: '100.00',
    spentToday: '0.00',
    dailyLimit: '38.70',
    categories: [],
    ...overrides,
  };
}

describe('money arithmetic', () => {
  describe('hundredths', () => {
    it('round-trips what Postgres returns', () => {
      expect(toHundredths('635.25')).toBe(63525);
      expect(toHundredths('2000000.00')).toBe(200000000);
      // KHR as this app writes it, with no decimals at all.
      expect(toHundredths('2000000')).toBe(200000000);
      expect(toHundredths('0')).toBe(0);
    });

    it('stays exact at the top of the column', () => {
      // numeric(14,2) holds up to 999,999,999,999.99.
      const units = toHundredths('999999999999.99');
      expect(units).toBe(99999999999999);
      expect(Number.isSafeInteger(units)).toBe(true);
      expect(fromHundredths(units, 'USD')).toBe('999999999999.99');
    });

    it('writes each currency the way that currency is written', () => {
      expect(fromHundredths(63525, 'USD')).toBe('635.25');
      expect(fromHundredths(200000000, 'KHR')).toBe('2000000');
      expect(fromHundredths(0, 'USD')).toBe('0.00');
      expect(fromHundredths(0, 'KHR')).toBe('0');
    });

    it('refuses something that is not an amount', () => {
      expect(() => toHundredths('twelve')).toThrow();
      expect(() => toHundredths('1,200.00')).toThrow();
    });
  });

  describe('subtraction', () => {
    it('is exact where a float would not be', () => {
      // 0.1 + 0.2 territory: 1000.10 - 1000.00 is 0.10, not 0.09999999999990905.
      expect(subtractAmounts('1000.10', '1000.00', 'USD')).toBe('0.10');
      expect(subtractAmounts('1200.00', '635.25', 'USD')).toBe('564.75');
    });

    it('goes negative when the month is overspent', () => {
      expect(subtractAmounts('100.00', '150.50', 'USD')).toBe('-50.50');
    });
  });

  describe('division, which is always an allowance', () => {
    it("matches PLAN section 6's own example", () => {
      // "$350 / 31 = $11.29" -- 11.2903..., rounded down.
      expect(divideAmount('350.00', 31, 'USD')).toBe('11.29');
    });

    it('rounds down, never to nearest', () => {
      // 11.295 would go up to 11.30 if rounded to nearest, and thirty-one days
      // of a cent the user does not have is a real overspend.
      expect(divideAmount('350.15', 31, 'USD')).toBe('11.29');
      expect(divideAmount('10.00', 3, 'USD')).toBe('3.33');
    });

    it('rounds riel down to a whole riel', () => {
      // 2,000,000 / 31 = 64,516.129 -- and there is no such thing as a tenth of
      // a riel.
      expect(divideAmount('2000000.00', 31, 'KHR')).toBe('64516');
      expect(divideAmount('1000', 3, 'KHR')).toBe('333');
    });

    it('returns null rather than an infinity for no days', () => {
      expect(divideAmount('350.00', 0, 'USD')).toBeNull();
      expect(divideAmount('350.00', -1, 'USD')).toBeNull();
    });
  });

  describe('a share of an amount', () => {
    it('takes the percentage a threshold names', () => {
      expect(percentOfAmount('1200.00', 80, 'USD')).toBe('960.00');
      expect(percentOfAmount('1200.00', 50, 'USD')).toBe('600.00');
      expect(percentOfAmount('1200.00', 100, 'USD')).toBe('1200.00');
    });

    it('rounds down to the currency step', () => {
      expect(percentOfAmount('1000.50', 90, 'USD')).toBe('900.45');
      expect(percentOfAmount('2000000', 90, 'KHR')).toBe('1800000');
      expect(percentOfAmount('1001', 90, 'KHR')).toBe('900');
    });
  });

  describe('comparison', () => {
    it('does not compare as text', () => {
      // "9.00" > "10.00" as strings, which is the bug this exists to avoid.
      expect(compareAmounts('9.00', '10.00')).toBe(-1);
      expect(compareAmounts('10.00', '9.00')).toBe(1);
      expect(compareAmounts('12.50', '12.5')).toBe(0);
    });
  });
});

describe('the alert rules', () => {
  it('says nothing when everything is within its limits', () => {
    expect(evaluateAlerts(SETTINGS, [input()])).toEqual([]);
  });

  describe('DAILY_OVER', () => {
    it('fires when today has passed the limit', () => {
      const alerts = evaluateAlerts(SETTINGS, [input({ spentToday: '45.00' })]);

      expect(alerts).toEqual([
        {
          code: 'DAILY_OVER',
          currency: 'USD',
          limit: '38.70',
          actual: '45.00',
          categoryId: null,
          categoryName: null,
          thresholdPct: null,
        },
      ]);
    });

    it('does not fire at exactly the limit', () => {
      // Level is not over. An alert that fires when you are level is one people
      // learn to ignore, and then it is useless the once it matters.
      expect(evaluateAlerts(SETTINGS, [input({ spentToday: '38.70' })])).toEqual([]);
    });

    it('stays quiet when the user turned it off', () => {
      const settings = { ...SETTINGS, notifyDailyOver: false };
      expect(evaluateAlerts(settings, [input({ spentToday: '45.00' })])).toEqual([]);
    });

    it('cannot fire when there is no limit to pass', () => {
      expect(evaluateAlerts(SETTINGS, [input({ dailyLimit: null, spentToday: '45.00' })])).toEqual(
        [],
      );
    });
  });

  describe('CATEGORY_OVER', () => {
    const food = { categoryId: 'c0ffee00-0000-4000-8000-000000000001', name: 'Food' };

    it('fires per category, with the category named', () => {
      const alerts = evaluateAlerts(SETTINGS, [
        input({ categories: [{ ...food, amount: '133.95', budget: '120.00' }] }),
      ]);

      expect(alerts).toEqual([
        {
          code: 'CATEGORY_OVER',
          currency: 'USD',
          limit: '120.00',
          actual: '133.95',
          categoryId: food.categoryId,
          categoryName: 'Food',
          thresholdPct: null,
        },
      ]);
    });

    it('does not fire at exactly the budget', () => {
      const alerts = evaluateAlerts(SETTINGS, [
        input({ categories: [{ ...food, amount: '120.00', budget: '120.00' }] }),
      ]);

      expect(alerts).toEqual([]);
    });

    it('ignores a category with no budget', () => {
      const alerts = evaluateAlerts(SETTINGS, [
        input({ categories: [{ ...food, amount: '500.00', budget: null }] }),
      ]);

      expect(alerts).toEqual([]);
    });

    it('stays quiet when the user turned it off', () => {
      const settings = { ...SETTINGS, notifyCategoryOver: false };
      const alerts = evaluateAlerts(settings, [
        input({ categories: [{ ...food, amount: '133.95', budget: '120.00' }] }),
      ]);

      expect(alerts).toEqual([]);
    });
  });

  describe('MONTHLY_THRESHOLD', () => {
    it('fires at exactly the threshold, not after it', () => {
      // 80% of 1200 is 960. The point of this one is to warn before the money
      // is gone, so it fires on the 960th dollar rather than the 961st -- the
      // deliberate exception to the rule above.
      const alerts = evaluateAlerts(SETTINGS, [input({ spent: '960.00' })]);

      expect(alerts).toEqual([
        {
          code: 'MONTHLY_THRESHOLD',
          currency: 'USD',
          limit: '960.00',
          actual: '960.00',
          categoryId: null,
          categoryName: null,
          thresholdPct: 80,
        },
      ]);
    });

    it('does not fire a cent below it', () => {
      expect(evaluateAlerts(SETTINGS, [input({ spent: '959.99' })])).toEqual([]);
    });

    it('cannot fire for a currency with no income', () => {
      // 80% of nothing would be nothing, and the alert would fire on the first
      // riel spent -- the opposite of useful.
      const alerts = evaluateAlerts(SETTINGS, [
        input({ currency: 'KHR', income: null, spent: '40000' }),
      ]);

      expect(alerts).toEqual([]);
    });

    it('works in riel at its own scale', () => {
      const alerts = evaluateAlerts(SETTINGS, [
        input({ currency: 'KHR', income: '2000000', spent: '1600000', dailyLimit: null }),
      ]);

      expect(alerts).toEqual([
        {
          code: 'MONTHLY_THRESHOLD',
          currency: 'KHR',
          limit: '1600000',
          actual: '1600000',
          categoryId: null,
          categoryName: null,
          thresholdPct: 80,
        },
      ]);
    });
  });

  it('keeps the two currencies apart', () => {
    const alerts = evaluateAlerts(SETTINGS, [
      input({ currency: 'USD', spentToday: '45.00' }),
      input({
        currency: 'KHR',
        income: '2000000',
        spent: '100',
        spentToday: '0',
        dailyLimit: null,
      }),
    ]);

    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.currency).toBe('USD');
  });
});
