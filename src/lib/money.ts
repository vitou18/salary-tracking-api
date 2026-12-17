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
 * summing belongs there -- every total this app reports is a `sum()`, not a
 * loop in JavaScript.
 *
 * **Why there is still arithmetic here.** The dashboard divides (PLAN section
 * 6: "safe per day = remaining income / days left including today"), and the
 * divisor is a count of days in the *user's* timezone. Rather than push that
 * into SQL, where the formula would be hard to read and harder to test, the few
 * sums and divisions it needs are done below in exact integer hundredths --
 * the same scale as the `numeric(14,2)` column, so nothing is lost on the way
 * in or out. `999,999,999,999.99` is `99,999,999,999,999` hundredths, still
 * well inside `Number.MAX_SAFE_INTEGER`, so these are exact integers and not
 * floats pretending.
 *
 * Hundredths are the column's scale, not a claim about currency. There is no
 * "riel cent": `fromHundredths` writes each currency the way that currency is
 * written, and `divideAmount` rounds down to a whole riel.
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

// ---------------------------------------------------------------------------
// Exact arithmetic, in integer hundredths. See the module comment for why this
// is here at all, and why hundredths are safe.
// ---------------------------------------------------------------------------

/**
 * An amount as an exact integer number of hundredths.
 *
 * Accepts what Postgres returns (`"635.25"`, `"2000000.00"`) and what this
 * module emits for KHR (`"2000000"`). Not a validator -- `parseAmount` is --
 * so it assumes a plain decimal and throws on anything else rather than
 * returning a quietly wrong number.
 */
export function toHundredths(value: string): number {
  const match = /^(-?)(\d+)(?:\.(\d{0,2})\d*)?$/.exec(value.trim());
  if (!match) throw new Error(`not an amount: ${value}`);

  const [, sign, whole, fraction = ''] = match as unknown as [string, string, string, string?];
  const units = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));

  return sign === '-' ? -units : units;
}

/** The other direction, written the way this currency writes amounts. */
export function fromHundredths(units: number, currency: Currency): string {
  const negative = units < 0;
  const absolute = Math.abs(units);
  const text = `${Math.trunc(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`;

  return `${negative ? '-' : ''}${formatAmount(text, currency)}`;
}

/** `a - b`, both as amounts in the same currency. Never across currencies. */
export function subtractAmounts(a: string, b: string, currency: Currency): string {
  return fromHundredths(toHundredths(a) - toHundredths(b), currency);
}

/**
 * `amount / divisor`, **rounded down** to something this currency can actually
 * be paid in -- a cent for USD, a whole riel for KHR.
 *
 * Down, not nearest, because every use of this is a limit or an allowance:
 * "you may spend this much per day". Rounding 11.295 up to 11.30 tells someone
 * they can spend a cent they do not have, thirty-one times over. PLAN section 6
 * rounds the same way in its own example -- $350 over 31 days is $11.29, not
 * $11.30.
 *
 * Returns `null` for a divisor of zero rather than an infinity: a month with no
 * days left has no per-day figure, and that is a real case (see the dashboard).
 */
export function divideAmount(amount: string, divisor: number, currency: Currency): string | null {
  if (!Number.isInteger(divisor) || divisor <= 0) return null;

  // The step this currency moves in, in hundredths: 1 cent, or 100 for a riel.
  const step = DECIMALS[currency] === 0 ? 100 : 1;
  const exact = toHundredths(amount) / divisor;

  return fromHundredths(Math.floor(exact / step) * step, currency);
}

/** `-1`, `0` or `1`, comparing two amounts of the same currency. */
export function compareAmounts(a: string, b: string): number {
  return Math.sign(toHundredths(a) - toHundredths(b));
}

/**
 * `share` per cent of `amount`, rounded down to the currency's step -- the
 * figure a monthly threshold alert compares against.
 */
export function percentOfAmount(amount: string, share: number, currency: Currency): string {
  const step = DECIMALS[currency] === 0 ? 100 : 1;
  const exact = (toHundredths(amount) * share) / 100;

  return fromHundredths(Math.floor(exact / step) * step, currency);
}
