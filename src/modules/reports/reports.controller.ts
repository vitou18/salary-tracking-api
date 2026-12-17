import type { Request, Response } from 'express';
import { sendData } from '../../lib/response';
import { requireUser } from '../../middleware/auth';
import { attachmentFilename, toCsv, type CsvColumn } from '../../lib/csv';
import type { ExpenseResponse } from '../expenses/expenses.schema';
import { getExportRows, getHistory, getMonthlyReport } from './reports.service';
import type { ExportQuery, HistoryQuery, MonthlyReportQuery } from './reports.schema';

export async function getMonthly(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const { month } = req.valid.query as MonthlyReportQuery;

  const report = await req.ctx.withDb((sql) =>
    getMonthlyReport(sql, user.id, user.timezone, month),
  );

  sendData(res, report);
}

export async function getHistoryReport(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const query = req.valid.query as HistoryQuery;

  const history = await req.ctx.withDb((sql) => getHistory(sql, user.id, user.timezone, query));

  sendData(res, history);
}

/**
 * The CSV columns, in the order they appear (PLAN 8.2: "CSV column list").
 *
 * **Two amount columns, not one amount and a currency.** The point of this file
 * is that somebody opens it and selects a column to total it. With a single
 * amount column beside a currency column, that total silently adds dollars to
 * riel -- the one thing this whole app refuses to do, undone by the export.
 * Split into two, every column sums correctly and a mixed total is not
 * expressible. Which currency a row is in is whichever column is filled.
 *
 * `userText` marks the columns a person wrote. Those get the formula guard; the
 * generated ones do not, because prefixing a date or an amount would turn a
 * number the spreadsheet can add into text it cannot. See src/lib/csv.ts.
 */
const EXPORT_COLUMNS: CsvColumn<ExpenseResponse>[] = [
  // The local calendar date, not the instant: this is a statement of which day
  // money was spent, and that is a question about where the user was.
  { header: 'date', value: (row) => row.localDate },
  { header: 'time', value: (row) => row.localTime },
  { header: 'category', value: (row) => row.category.name, userText: true },
  { header: 'name', value: (row) => row.name, userText: true },
  { header: 'payment_method', value: (row) => row.paymentMethod },
  { header: 'note', value: (row) => row.note, userText: true },
  { header: 'amount_usd', value: (row) => (row.currency === 'USD' ? row.amount : '') },
  { header: 'amount_khr', value: (row) => (row.currency === 'KHR' ? row.amount : '') },
  // So a reader can tell what the monthly job created from what was typed in.
  { header: 'recurring', value: (row) => (row.recurringId === null ? 'no' : 'yes') },
];

export async function getExport(req: Request, res: Response): Promise<void> {
  const { user } = requireUser(req);
  const query = req.valid.query as ExportQuery;

  const { expenses, scope } = await req.ctx.withDb((sql) =>
    getExportRows(sql, user.id, user.timezone, query),
  );

  req.ctx.log.info('export written', { userId: user.id, rows: expenses.length, scope });

  // Not the success envelope: this is a file, and PLAN section 7 makes the CSV
  // download the one documented exception to `{ "data": ... }`.
  res
    .status(200)
    .type('text/csv; charset=utf-8')
    // `scope` is a validated month or the literal `all`, and
    // `attachmentFilename` refuses anything that is not [A-Za-z0-9._-].
    .set('Content-Disposition', attachmentFilename(`salary-tracking-${scope}.csv`))
    // A download that a proxy served from cache would be last month's figures
    // under this month's name.
    .set('Cache-Control', 'no-store')
    .send(toCsv(EXPORT_COLUMNS, expenses));
}

export { EXPORT_COLUMNS };
