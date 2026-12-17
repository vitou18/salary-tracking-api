/**
 * Dates, worked out in the **user's** timezone rather than the server's
 * (PLAN section 6). A Worker has no meaningful local time -- it runs in
 * whichever data centre took the request -- so "today" and "this month" have to
 * be derived from the `timezone` on the user's profile, and never from `new
 * Date()` alone.
 *
 * Months are `YYYY-MM` on the wire and the first of the month as a `date` in
 * Postgres, which is what `monthly_incomes.month` and
 * `monthly_summary(user, month)` expect.
 *
 * The heavy lifting -- which calendar day an instant falls on, and the exact
 * instants a month spans -- is done in SQL by `user_local_date()` and
 * `user_month_range()` (drizzle/migrations/0002), so a report and this module
 * can never disagree about where a month starts. What is here is the part the
 * API needs before it reaches Postgres: parsing, bounds, and "which month is it
 * for this person right now".
 */

/** `YYYY-MM`, the month format in PLAN section 7. */
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * Nothing before 2000 or after 2100. Not a technical limit: a year outside it
 * in a query is a bug or a typo, and silently accepting `0202-12` would produce
 * an empty report instead of an error.
 */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

export interface ParsedMonth {
  /** As it came in: `2026-12`. */
  month: string;
  year: number;
  /** 1-12, as a person counts months. */
  monthOfYear: number;
  /** `2026-12-01`, for a Postgres `date` column. */
  firstDay: string;
}

export function parseMonth(value: string): ParsedMonth | null {
  const match = MONTH.exec(value.trim());
  if (!match) return null;

  const [, yearText, monthText] = match as unknown as [string, string, string];
  const year = Number(yearText);
  const monthOfYear = Number(monthText);

  if (year < MIN_YEAR || year > MAX_YEAR) return null;

  return { month: value.trim(), year, monthOfYear, firstDay: `${yearText}-${monthText}-01` };
}

export function isValidYear(year: number): boolean {
  return Number.isInteger(year) && year >= MIN_YEAR && year <= MAX_YEAR;
}

export const YEAR_RANGE = { min: MIN_YEAR, max: MAX_YEAR } as const;

/**
 * The calendar date where this person is, as `YYYY-MM-DD`.
 *
 * `en-CA` because its short date format *is* ISO 8601, which saves assembling
 * the parts by hand. `Intl` carries the full IANA database on this runtime, so
 * this is correct across a daylight-saving change -- which Cambodia does not
 * observe, but a user who moves to one that does would notice.
 */
export function todayIn(timezone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** The month this person is in, as `YYYY-MM`. */
export function currentMonthIn(timezone: string, now: Date = new Date()): string {
  return todayIn(timezone, now).slice(0, 7);
}

/** The year this person is in. For `GET /monthly-incomes` with no `year`. */
export function currentYearIn(timezone: string, now: Date = new Date()): number {
  return Number(todayIn(timezone, now).slice(0, 4));
}

/**
 * Days in a calendar month. Day 0 of the next month is the last day of this
 * one, and `Date.UTC` keeps the server's own timezone out of it -- the month
 * length is a property of the calendar, not of where the code runs.
 */
export function daysInMonth(year: number, monthOfYear: number): number {
  return new Date(Date.UTC(year, monthOfYear, 0)).getUTCDate();
}

/**
 * Days left in the month including today, which is the denominator of
 * "safe per day" (PLAN section 6). Returns the whole month when `today` is not
 * in it, so a report for a past or future month divides by its real length.
 */
export function daysRemainingIn(month: ParsedMonth, today: string): number {
  const total = daysInMonth(month.year, month.monthOfYear);
  if (!today.startsWith(month.month)) return total;

  return total - Number(today.slice(8, 10)) + 1;
}

/**
 * The month `delta` months away, as `-1` for the previous one.
 *
 * Built from the year and month numbers rather than by adding to a `Date`,
 * because adding a month to the 31st of a month is a different question with a
 * different answer -- and the only thing wanted here is "which month comes
 * before December". `Math.floor` keeps the arithmetic right for negative
 * deltas that cross a year.
 *
 * Returns `null` outside the year range, so a caller asking for 24 months of
 * history from January 2000 is told rather than handed `1998-01`.
 */
export function shiftMonth(month: ParsedMonth, delta: number): ParsedMonth | null {
  const zeroBased = month.year * 12 + (month.monthOfYear - 1) + delta;
  const year = Math.floor(zeroBased / 12);
  const monthOfYear = (zeroBased % 12) + 1;

  if (!isValidYear(year)) return null;

  const padded = String(monthOfYear).padStart(2, '0');

  return {
    month: `${year}-${padded}`,
    year,
    monthOfYear,
    firstDay: `${year}-${padded}-01`,
  };
}

/**
 * `count` months ending with `month`, oldest first -- what a history chart
 * draws along its x axis. Months that fall outside the year range are left out
 * rather than clamped, so the series never contains a month this app refuses to
 * talk about.
 */
export function monthsEndingWith(month: ParsedMonth, count: number): ParsedMonth[] {
  const months: ParsedMonth[] = [];

  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const shifted = shiftMonth(month, -offset);
    if (shifted) months.push(shifted);
  }

  return months;
}

/** Every date of a month as `YYYY-MM-DD`, so a daily series has no gaps. */
export function datesInMonth(month: ParsedMonth): string[] {
  const total = daysInMonth(month.year, month.monthOfYear);
  const dates: string[] = [];

  for (let day = 1; day <= total; day += 1) {
    dates.push(`${month.month}-${String(day).padStart(2, '0')}`);
  }

  return dates;
}
