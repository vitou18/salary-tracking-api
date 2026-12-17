import { withUserSnapshot, type Sql } from '../../lib/db';
import { currentMonthIn, parseMonth, todayIn } from '../../lib/dates';
import { NotFoundError } from '../../lib/errors';
import { selectExpenses } from '../expenses/expenses.service';
import { buildMonthFigures, selectMonthSummary } from '../summary/month-figures';
import { evaluateAlerts, getAlertSettings, toAlertInputs } from '../alerts/alerts.service';
import type { DashboardResponse } from './dashboard.schema';

/**
 * The dashboard (PLAN M7).
 *
 * Every figure on it comes from `buildMonthFigures` in
 * `src/modules/summary/month-figures.ts`, where PLAN section 6's formulas are
 * written out; `/alerts/current` (M9) judges the same figures against the same
 * rules. This file's job is only to fetch, assemble and hand back.
 *
 * Everything runs in one `withUserSnapshot` transaction -- REPEATABLE READ, so
 * every statement sees the same instant. Not for speed, for agreement: the
 * default READ COMMITTED takes a fresh snapshot per statement, so the totals,
 * today's items and the recent list could land either side of an expense logged
 * between them and report a `spent` that does not match the list beneath it. A
 * dashboard that does not add up is worse than a slow one, and that particular
 * bug is one nobody would ever reproduce on purpose.
 */

/** How many recent items the dashboard carries. */
const RECENT_LIMIT = 10;

export async function getDashboard(
  sql: Sql,
  userId: string,
  timezone: string,
  requestedMonth: string | undefined,
): Promise<DashboardResponse> {
  const month = parseMonth(requestedMonth ?? currentMonthIn(timezone));

  // The query schema has already refused anything unparseable, and
  // `currentMonthIn` cannot produce a bad month, so this is unreachable --
  // thrown rather than asserted so a future caller finds out loudly.
  if (!month) throw new NotFoundError('month');

  return withUserSnapshot(sql, userId, async (tx) => {
    // One round trip for all four. The settings are needed *before* the figures
    // can be built, but not before they can be fetched, so they go in parallel
    // rather than in front.
    const [summaries, settings, todayItems, recent] = await Promise.all([
      selectMonthSummary(tx, userId, month),
      getAlertSettings(tx),
      // Today's items, by the user's calendar. Scoped to the month being shown
      // as well, so a dashboard for a past month shows an empty list rather
      // than today's spending under a December heading.
      selectExpenses(tx, {
        month: month.month,
        page: 1,
        pageSize: 100,
        sort: '-spentAt',
        // `buildMonthFigures` works today out too, from the same timezone on
        // the same request; this query is fetched in the same round trip and so
        // cannot wait for it.
        localDate: todayIn(timezone),
      }),
      selectExpenses(tx, {
        month: month.month,
        page: 1,
        pageSize: RECENT_LIMIT,
        sort: '-spentAt',
      }),
    ]);

    const figures = buildMonthFigures(summaries, settings, timezone, month);

    return {
      month: figures.month,
      today: figures.today,
      isCurrentMonth: figures.isCurrentMonth,
      daysInMonth: figures.daysInMonth,
      daysRemaining: figures.daysRemaining,
      currencies: figures.currencies,
      todayItems: todayItems.expenses,
      recent: recent.expenses,
      alerts: evaluateAlerts(settings, toAlertInputs(figures)),
    };
  });
}
