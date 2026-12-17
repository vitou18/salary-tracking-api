import type { Currency } from '../config/constants';

/**
 * Money. PLAN section 6: `numeric(14,2)` in Postgres, **strings** in JSON,
 * never a JavaScript number.
 *
 * Nothing here converts between currencies, and nothing here adds two amounts
 * of different ones. USD and KHR are kept side by side everywhere -- in totals,
 * limits, budgets and alerts -- because a rate would be a guess and a wrong
 * total is worse than two right ones.
 *
 * **Why strings and not numbers.** `0.1 + 0.2` is `0.30000000000000004`, and a
 * monthly total is thousands of additions. Postgres `numeric` is exact, so
 * arithmetic belongs there; this module only parses, checks and formats.
 *
 * **Why not minor units.** Riel has no subunit in circulation, so "cents" would
 * mean one thing for USD and nothing for KHR. The decimal string is what both
 * the database column and a person actually use.
 */

/**
 * `numeric(14,2)` holds 14 digits with 2 after the point, so twelve before it:
 * up to 999,999,999,999.99. More than enough for a salary in riel, which is the
 * largest thing this app stores.
 */
const MAX_INTEGER_DIGITS = 12;

/** How many decimals each currency is written with. */
const DECIMALS: Record<Currency, number> = {
  USD: 2,
  // Riel has no subunit in everyday use: amounts are whole riel, and showing
  // "2000000.00" invites a reader to count the zeros wrong (PLAN section 7).
  KHR: 0,
};

/** An amount with the currency it is in. The two never travel apart. */
export interface Money {
  amount: string;
  currency: Currency;
}

export type MoneyProblem =
  'not-a-number' | 'too-many-decimals' | 'too-large' | 'negative' | 'khr-has-no-subunit';

/**
 * Checks and normalises an amount written as a string.
 *
 * Returns the amount as this currency writes it -- `"12.50"` for USD,
 * `"2000000"` for KHR -- or a reason it is not acceptable. The caller turns
 * that reason into a 422; see each module's schema file.
 */
export function parseAmount(
  value: string,
  currency: Currency,
  options: { allowZero?: boolean } = {},
): { ok: true; amount: string } | { ok: false; problem: MoneyProblem } {
  const text = value.trim();

  // Deliberately strict: no thousands separators, no currency symbols, no
  // exponent, no leading `+`. Anything the UI sends should already be a plain
  // decimal, and quietly accepting "1,200" would hide a bug in the UI.
  const match = /^(-?)(\d{1,15})(?:\.(\d{1,10}))?$/.exec(text);
  if (!match) return { ok: false, problem: 'not-a-number' };

  const [, sign, whole, fraction = ''] = match as unknown as [string, string, string, string?];

  const isZero = /^0*$/.test(whole) && /^0*$/.test(fraction);
  if (sign === '-' && !isZero) return { ok: false, problem: 'negative' };
  if (isZero && options.allowZero !== true) return { ok: false, problem: 'negative' };

  const decimals = DECIMALS[currency];

  // Trailing zeros are not precision: "12.50" and "12.5" are the same amount,
  // and "2000000.00" is a whole number of riel.
  const significant = fraction.replace(/0+$/, '');
  if (significant.length > decimals) {
    return {
      ok: false,
      problem: currency === 'KHR' ? 'khr-has-no-subunit' : 'too-many-decimals',
    };
  }

  const integer = whole.replace(/^0+(?=\d)/, '');
  if (integer.length > MAX_INTEGER_DIGITS) return { ok: false, problem: 'too-large' };

  return { ok: true, amount: formatAmount(`${integer}.${fraction}`, currency) };
}

/**
 * The way this currency writes an amount, from whatever Postgres returned.
 * `numeric(14,2)` always comes back with two decimals, so KHR arrives as
 * `"2000000.00"` and has to lose them.
 *
 * Truncation rather than rounding is safe here because the column cannot hold
 * a fraction of a riel in the first place: anything after the point is already
 * `00`, enforced on the way in.
 */
export function formatAmount(value: string, currency: Currency): string {
  const [whole = '0', fraction = ''] = value.trim().split('.');
  const decimals = DECIMALS[currency];
  const integer = whole.replace(/^0+(?=\d)/, '') || '0';

  if (decimals === 0) return integer;
  return `${integer}.${fraction.padEnd(decimals, '0').slice(0, decimals)}`;
}

/** A row from Postgres as a `Money`, or `null` when the column was null. */
export function toMoney(value: string | null, currency: Currency): Money | null {
  if (value === null) return null;
  return { amount: formatAmount(value, currency), currency };
}

/**
 * What to send Postgres for a `numeric(14,2)` column. KHR arrives here without
 * decimals, and the column wants them, so they go back on.
 */
export function toNumeric(money: Money): string {
  const [whole = '0', fraction = ''] = money.amount.split('.');
  return `${whole}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

/** A sentence a person can act on, for the `issue` of a 422. */
export function describeMoneyProblem(problem: MoneyProblem, currency: Currency): string {
  switch (problem) {
    case 'not-a-number':
      return 'must be an amount like "12.50", with no symbols or separators';
    case 'too-many-decimals':
      return `must have at most ${DECIMALS[currency]} decimal places`;
    case 'too-large':
      return 'is larger than this app can store';
    case 'negative':
      return 'must be greater than zero';
    case 'khr-has-no-subunit':
      return 'must be a whole number of riel';
  }
}

/** How many decimals a currency is written with, for the docs and the UI. */
export function decimalsFor(currency: Currency): number {
  return DECIMALS[currency];
}
