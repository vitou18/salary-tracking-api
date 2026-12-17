import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount, toNumeric } from '../src/lib/money';
import {
  currentMonthIn,
  currentYearIn,
  daysInMonth,
  daysRemainingIn,
  parseMonth,
  todayIn,
} from '../src/lib/dates';

/**
 * Money and dates are the two places in this app where a small mistake is
 * invisible: a cent lost to rounding, or a month that starts a few hours early,
 * looks like a plausible number rather than an error. Both run on CPU alone, so
 * these tests need no database.
 */

describe('parseAmount', () => {
  it('accepts a plain decimal and writes it the way the currency does', () => {
    expect(parseAmount('12.5', 'USD')).toEqual({ ok: true, amount: '12.50' });
    expect(parseAmount('12', 'USD')).toEqual({ ok: true, amount: '12.00' });
    expect(parseAmount('0012.50', 'USD')).toEqual({ ok: true, amount: '12.50' });
  });

  it('writes KHR without decimals, because riel has no subunit', () => {
    expect(parseAmount('2000000', 'KHR')).toEqual({ ok: true, amount: '2000000' });
    // Postgres hands back numeric(14,2), so trailing zeros have to be tolerated
    // on the way in too -- they are not precision, they are the column.
    expect(parseAmount('2000000.00', 'KHR')).toEqual({ ok: true, amount: '2000000' });
  });

  it('refuses a fraction of a riel rather than rounding it away', () => {
    // Rounding here would silently change what the user typed. 422 asks them.
    expect(parseAmount('1000.50', 'KHR')).toEqual({ ok: false, problem: 'khr-has-no-subunit' });
  });

  it('refuses more than two decimals on USD', () => {
    expect(parseAmount('12.505', 'USD')).toEqual({ ok: false, problem: 'too-many-decimals' });
    // ...but a trailing zero past two places is the same amount, not precision.
    expect(parseAmount('12.500', 'USD')).toEqual({ ok: true, amount: '12.50' });
  });

  it('refuses anything that is not a plain decimal', () => {
    for (const value of ['1,200.00', '$12.50', '12.5e3', '+12.50', 'twelve', '', ' ', '1.2.3']) {
      expect(parseAmount(value, 'USD').ok, `"${value}" should be refused`).toBe(false);
    }
  });

  it('refuses negatives and, by default, zero', () => {
    expect(parseAmount('-5.00', 'USD')).toEqual({ ok: false, problem: 'negative' });
    expect(parseAmount('0.00', 'USD')).toEqual({ ok: false, problem: 'negative' });
  });

  it('allows zero where zero is a real answer, such as income', () => {
    // "I earned nothing in dollars this month" is a statement; an expense of
    // nothing is not.
    expect(parseAmount('0', 'USD', { allowZero: true })).toEqual({ ok: true, amount: '0.00' });
    expect(parseAmount('-0.00', 'USD', { allowZero: true })).toEqual({ ok: true, amount: '0.00' });
  });

  it('refuses more than numeric(14,2) can hold', () => {
    // Twelve integer digits fit; thirteen do not.
    expect(parseAmount('999999999999.99', 'USD')).toEqual({ ok: true, amount: '999999999999.99' });
    expect(parseAmount('1000000000000', 'USD')).toEqual({ ok: false, problem: 'too-large' });
  });
});

describe('formatAmount', () => {
  it('turns what Postgres returns into what the currency writes', () => {
    expect(formatAmount('1200.00', 'USD')).toBe('1200.00');
    expect(formatAmount('2000000.00', 'KHR')).toBe('2000000');
    expect(formatAmount('0.00', 'KHR')).toBe('0');
    expect(formatAmount('0.00', 'USD')).toBe('0.00');
  });
});

describe('toNumeric', () => {
  it('puts the decimals back for a numeric(14,2) column', () => {
    expect(toNumeric({ amount: '2000000', currency: 'KHR' })).toBe('2000000.00');
    expect(toNumeric({ amount: '12.50', currency: 'USD' })).toBe('12.50');
  });

  it('round-trips through the column without drift', () => {
    for (const [amount, currency] of [
      ['12.50', 'USD'],
      ['0.01', 'USD'],
      ['2000000', 'KHR'],
      ['1', 'KHR'],
    ] as const) {
      expect(formatAmount(toNumeric({ amount, currency }), currency)).toBe(amount);
    }
  });
});

describe('parseMonth', () => {
  it('reads YYYY-MM and gives the first of that month', () => {
    expect(parseMonth('2026-12')).toEqual({
      month: '2026-12',
      year: 2026,
      monthOfYear: 12,
      firstDay: '2026-12-01',
    });
  });

  it('refuses anything else', () => {
    for (const value of ['2026-13', '2026-00', '2026', '2026-1', '26-01', '2026-12-01', '']) {
      expect(parseMonth(value), `"${value}" should be refused`).toBeNull();
    }
  });

  it('refuses a year outside 2000-2100, which is always a typo', () => {
    expect(parseMonth('0202-12')).toBeNull();
    expect(parseMonth('9999-12')).toBeNull();
  });
});

describe('daysInMonth', () => {
  it('knows the short months and leap years', () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 4)).toBe(30);
    expect(daysInMonth(2026, 12)).toBe(31);
    // 2100 is divisible by 4 but not a leap year.
    expect(daysInMonth(2100, 2)).toBe(28);
  });
});

describe('daysRemainingIn', () => {
  const december = parseMonth('2026-12');

  it('counts today as one of the days left', () => {
    expect(daysRemainingIn(december!, '2026-12-01')).toBe(31);
    expect(daysRemainingIn(december!, '2026-12-17')).toBe(15);
    expect(daysRemainingIn(december!, '2026-12-31')).toBe(1);
  });

  it('gives the whole month for a month that is not the current one', () => {
    // A report for last month divides by its real length, not by nothing.
    expect(daysRemainingIn(december!, '2027-03-05')).toBe(31);
  });
});

describe("the user's own timezone", () => {
  // 2026-12-17T16:30:00Z is 23:30 the same day in Phnom Penh, and 08:30 the
  // same day in Los Angeles -- but an hour and a half later it is tomorrow in
  // Phnom Penh while still today in Los Angeles.
  const lateEvening = new Date('2026-12-17T16:30:00Z');
  const pastMidnight = new Date('2026-12-17T17:30:00Z');

  it('works out today where the user is, not where the server is', () => {
    expect(todayIn('Asia/Phnom_Penh', lateEvening)).toBe('2026-12-17');
    expect(todayIn('Asia/Phnom_Penh', pastMidnight)).toBe('2026-12-18');
    expect(todayIn('America/Los_Angeles', pastMidnight)).toBe('2026-12-17');
    expect(todayIn('UTC', pastMidnight)).toBe('2026-12-17');
  });

  it('rolls the month over at the user’s midnight, not at UTC midnight', () => {
    // 23:30 on 31 December in Phnom Penh is still 16:30 UTC, so a server-clock
    // month would be right here and wrong ninety minutes later.
    const newYearsEve = new Date('2026-12-31T16:30:00Z');
    const newYearsDay = new Date('2026-12-31T17:30:00Z');

    expect(currentMonthIn('Asia/Phnom_Penh', newYearsEve)).toBe('2026-12');
    expect(currentMonthIn('Asia/Phnom_Penh', newYearsDay)).toBe('2027-01');
    expect(currentMonthIn('UTC', newYearsDay)).toBe('2026-12');
  });

  it('rolls the year over the same way', () => {
    const newYearsDay = new Date('2026-12-31T17:30:00Z');

    expect(currentYearIn('Asia/Phnom_Penh', newYearsDay)).toBe(2027);
    expect(currentYearIn('UTC', newYearsDay)).toBe(2026);
  });

  it('handles a timezone that observes daylight saving', () => {
    // Cambodia does not, but a user who moves somewhere that does would notice
    // if this were done with a fixed offset.
    const beforeSpringForward = new Date('2026-03-29T00:30:00Z');
    const afterSpringForward = new Date('2026-03-29T01:30:00Z');

    expect(todayIn('Europe/London', beforeSpringForward)).toBe('2026-03-29');
    expect(todayIn('Europe/London', afterSpringForward)).toBe('2026-03-29');
  });
});
