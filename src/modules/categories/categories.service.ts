import { withUser, type Sql, type Tx } from '../../lib/db';
import { iconUrl, type Currency } from '../../config/constants';
import { formatAmount, toNumeric } from '../../lib/money';
import { ApiError, ConflictError, NotFoundError } from '../../lib/errors';
import type {
  CategoryResponse,
  CreateCategoryBody,
  DeleteCategoryResponse,
  UpdateCategoryBody,
} from './categories.schema';

/**
 * Categories (PLAN M5).
 *
 * **The rule worth stating once.** A category that has spending behind it is
 * never deleted, because old reports have to keep their names and colours
 * (PLAN section 6). The database enforces that rather than trusting this code:
 * `expenses_category_fk` and `recurring_expenses_category_fk` are
 * `on delete restrict`, so a delete that should have archived raises a foreign
 * key violation instead of quietly losing a month of history.
 *
 * `deleteCategory` therefore decides which it is *and* relies on the constraint
 * as a backstop -- see the comment there.
 */

interface CategoryRow {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  monthly_budget: string | null;
  budget_currency: Currency;
  sort_order: number;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
  expense_count: number;
  recurring_count: number;
}

/**
 * Every read goes through this, so `expenseCount` is always present and the UI
 * can always tell whether Delete will archive. Counting in the same statement
 * costs one index scan per category and saves the UI a second request it would
 * otherwise make before every delete.
 */
const SELECT_CATEGORIES = (tx: Tx) => tx`
  select c.id, c.name, c.color, c.icon, c.monthly_budget, c.budget_currency,
         c.sort_order,
         c.archived_at, c.created_at, c.updated_at,
         (select count(*)::int from expenses e where e.category_id = c.id) as expense_count,
         (select count(*)::int from recurring_expenses r where r.category_id = c.id)
           as recurring_count
    from categories c
`;

function toResponse(row: CategoryRow): CategoryResponse {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    icon: row.icon,
    // Composed here, never stored: see UPLOADS_BASE_URL in config/constants.ts.
    iconUrl: row.icon === null ? null : iconUrl(row.icon),
    // The currency column is `not null default 'USD'`, so it holds a value even
    // when there is no budget. Reporting a currency with no amount would invite
    // the UI to show "USD 0"; the whole object is null instead.
    budget:
      row.monthly_budget === null
        ? null
        : {
            currency: row.budget_currency,
            amount: formatAmount(row.monthly_budget, row.budget_currency),
          },
    sortOrder: row.sort_order,
    archived: row.archived_at !== null,
    archivedAt: row.archived_at?.toISOString() ?? null,
    expenseCount: row.expense_count,
    recurringCount: row.recurring_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listCategories(
  sql: Sql,
  userId: string,
  options: { includeArchived: boolean },
): Promise<CategoryResponse[]> {
  const rows = await withUser(
    sql,
    userId,
    (tx) => tx<CategoryRow[]>`
      ${SELECT_CATEGORIES(tx)}
      where ${options.includeArchived ? tx`true` : tx`c.archived_at is null`}
      order by c.sort_order, lower(c.name)
    `,
  );

  return rows.map(toResponse);
}

export async function getCategory(sql: Sql, userId: string, id: string): Promise<CategoryResponse> {
  const [row] = await withUser(
    sql,
    userId,
    (tx) => tx<CategoryRow[]>`${SELECT_CATEGORIES(tx)} where c.id = ${id}`,
  );

  if (!row) throw new NotFoundError('category');

  return toResponse(row);
}

export async function createCategory(
  sql: Sql,
  userId: string,
  input: CreateCategoryBody,
): Promise<CategoryResponse> {
  try {
    const [created] = await withUser(sql, userId, async (tx) => {
      // Default to the end of the list. `coalesce` covers the first category of
      // an account that has somehow deleted all six defaults.
      const sortOrder =
        input.sortOrder ??
        (
          await tx<{ next: number }[]>`
            select coalesce(max(sort_order), 0) + 1 as next from categories
          `
        )[0]?.next ??
        1;

      const [row] = await tx<{ id: string }[]>`
        insert into categories
          (user_id, name, color, icon, monthly_budget, budget_currency, sort_order)
        values (
          ${userId}, ${input.name}, ${input.color}, ${input.icon ?? null},
          ${input.budget ? toNumeric(input.budget) : null},
          ${input.budget?.currency ?? 'USD'},
          ${sortOrder}
        )
        returning id
      `;

      if (!row) throw new Error('insert into categories returned no row');

      return tx<CategoryRow[]>`${SELECT_CATEGORIES(tx)} where c.id = ${row.id}`;
    });

    if (!created) throw new Error('category disappeared immediately after insert');

    return toResponse(created);
  } catch (error) {
    throw asNameConflict(error, input.name);
  }
}

export async function updateCategory(
  sql: Sql,
  userId: string,
  id: string,
  input: UpdateCategoryBody,
): Promise<CategoryResponse> {
  try {
    const [row] = await withUser(sql, userId, async (tx) => {
      // A plain object of the columns that change, so a field left out of the
      // body is left alone rather than every PATCH restating the whole row.
      // postgres.js renders `${tx(object, ...keys)}` as `"col" = $1, ...` with
      // the values bound, so nothing here is assembled as SQL text.
      const changes: Record<string, string | number | null> = {};

      if (input.name !== undefined) changes.name = input.name;
      if (input.color !== undefined) changes.color = input.color;
      // `null` clears it; `undefined` (left out of the body) leaves it alone.
      if (input.icon !== undefined) changes.icon = input.icon ?? null;
      if (input.sortOrder !== undefined) changes.sort_order = input.sortOrder;

      if (input.budget !== undefined) {
        // `null` clears the budget. The currency column is not null, so it
        // keeps whatever it held -- harmless, since a null amount means the
        // whole budget is absent.
        changes.monthly_budget = input.budget ? toNumeric(input.budget) : null;
        if (input.budget) changes.budget_currency = input.budget.currency;
      }

      // Only ever `false`: archiving is what DELETE does.
      if (input.archived === false) changes.archived_at = null;

      const updated = await tx<{ id: string }[]>`
        update categories
           set ${tx(changes, ...Object.keys(changes))}, updated_at = now()
         where id = ${id}
        returning id
      `;

      if (updated.count === 0) throw new NotFoundError('category');

      // A separate statement, not a data-modifying CTE: the main query of a
      // `with ... as (update ...)` reads the snapshot from before the update,
      // so the row would come back with its old values. A transaction does see
      // its own earlier statements.
      return tx<CategoryRow[]>`${SELECT_CATEGORIES(tx)} where c.id = ${id}`;
    });

    if (!row) throw new NotFoundError('category');

    return toResponse(row);
  } catch (error) {
    throw asNameConflict(error, input.name);
  }
}

/**
 * Delete if it has never been used; archive if it has.
 *
 * The counts are checked here so the answer can say which happened, but the
 * delete is still attempted inside the same transaction and the foreign key is
 * still `restrict`. If a row were inserted between the count and the delete,
 * Postgres refuses it and the catch below archives instead -- so the history is
 * safe even in the race, and the count is only ever an optimisation on the
 * common path.
 */
export async function deleteCategory(
  sql: Sql,
  userId: string,
  id: string,
): Promise<DeleteCategoryResponse> {
  return withUser(sql, userId, async (tx) => {
    const [existing] = await tx<CategoryRow[]>`${SELECT_CATEGORIES(tx)} where c.id = ${id}`;
    if (!existing) throw new NotFoundError('category');

    const inUse = existing.expense_count > 0 || existing.recurring_count > 0;

    if (!inUse) {
      try {
        await tx.savepoint(async (sp) => {
          await sp`delete from categories where id = ${id}`;
        });
        return { outcome: 'deleted' as const, category: null };
      } catch (error) {
        // Something started using it between the count and the delete. Fall
        // through and archive, which is what the user wanted either way.
        if (!isForeignKeyViolation(error)) throw error;
      }
    }

    // `coalesce` so deleting an already-archived category is idempotent rather
    // than moving the archive date forward.
    const touched = await tx`
      update categories
         set archived_at = coalesce(archived_at, now()), updated_at = now()
       where id = ${id}
      returning id
    `;

    if (touched.count === 0) throw new NotFoundError('category');

    // A separate statement rather than a data-modifying CTE: the main query of
    // `with ... as (update ...)` reads the pre-update snapshot, so `archived_at`
    // would come back null. A transaction does see its own earlier statements.
    const [archived] = await tx<CategoryRow[]>`${SELECT_CATEGORIES(tx)} where c.id = ${id}`;

    if (!archived) throw new NotFoundError('category');

    return { outcome: 'archived' as const, category: toResponse(archived) };
  });
}

/**
 * Apply a new order to every category the user owns.
 *
 * One transaction, three statements, and no constraint to dance around:
 * `sort_order` carries only an index, not a unique constraint, so the rows can
 * be renumbered in place without a temporary pass through negative numbers.
 *
 * The ids given are numbered 1..n. Anything the caller left out is numbered
 * after them, in the order it already had -- which is what makes it safe for
 * the UI to send only the unarchived list it is actually showing.
 */
export async function reorderCategories(
  sql: Sql,
  userId: string,
  ids: string[],
): Promise<CategoryResponse[]> {
  const rows = await withUser(sql, userId, async (tx) => {
    // Every id has to be one of this user's, checked before anything moves.
    // Row-level security has already hidden other users' rows, so an id that
    // belongs to someone else is simply not found -- the same answer as one
    // that does not exist, which is what we want to give.
    const found = await tx<{ id: string }[]>`
      select id from categories where id = any(${ids}::uuid[])
    `;

    if (found.length !== ids.length) {
      const known = new Set(found.map((row) => row.id));
      const missing = ids.filter((id) => !known.has(id));

      // A 404 that names the ids, because the caller sent a list and otherwise
      // has to bisect it to find out which one the UI is holding stale. They
      // are the caller's own ids either way -- nothing is disclosed by echoing
      // them -- and the message stays the same whether the id belongs to
      // somebody else or to nobody.
      throw new ApiError(
        404,
        'NOT_FOUND',
        missing.length === 1
          ? 'That category does not exist.'
          : `${String(missing.length)} of those categories do not exist.`,
        { details: missing.map((id) => ({ field: 'ids', issue: `no category ${id}` })) },
      );
    }

    // `with ordinality` numbers the array in the order it was given, which is
    // the whole point -- `unnest` alone makes no promise about row order.
    // `updated_at` moves only for rows that actually changed position, so a
    // no-op reorder leaves every timestamp alone.
    await tx`
      update categories c
         set sort_order = v.ord, updated_at = now()
        from unnest(${ids}::uuid[]) with ordinality as v(id, ord)
       where c.id = v.id and c.sort_order <> v.ord
    `;

    // Everything not named keeps its relative order and follows on. Reading
    // `categories` here sees the statement above, because this is the same
    // transaction; it is a plain CTE feeding an update, not a data-modifying
    // one, so there is no pre-update snapshot to trip over.
    await tx`
      with rest as (
        select id,
               ${ids.length}::int + row_number() over (order by sort_order, lower(name)) as ord
          from categories
         where not (id = any(${ids}::uuid[]))
      )
      update categories c
         set sort_order = rest.ord, updated_at = now()
        from rest
       where c.id = rest.id and c.sort_order <> rest.ord
    `;

    return tx<CategoryRow[]>`
      ${SELECT_CATEGORIES(tx)}
      order by c.sort_order, lower(c.name)
    `;
  });

  return rows.map(toResponse);
}

/**
 * Checks that a category belongs to this user and is usable for new spending.
 * Exported for M6, which must not let an expense point at an archived category
 * -- the composite foreign key stops it pointing at *another user's* category,
 * but says nothing about archived.
 */
export async function assertCategoryUsable(tx: Tx, id: string): Promise<void> {
  const [row] = await tx<{ archived_at: Date | null }[]>`
    select archived_at from categories where id = ${id}
  `;

  // Row-level security has already hidden other users' categories, so "not
  // found" and "not yours" are the same answer here, which is what we want.
  if (!row) throw new NotFoundError('category');

  if (row.archived_at !== null) {
    throw new ConflictError('That category is archived. Restore it before adding spending to it.', [
      { field: 'categoryId', issue: 'is archived' },
    ]);
  }
}

/**
 * The unique index is on `(user_id, lower(name))`, and it covers archived rows
 * too -- which is why the message says so. A user who archived "Food" and then
 * tries to create it again gets this, and the right answer for them is to
 * restore the archived one.
 */
function asNameConflict(error: unknown, name: string | undefined): unknown {
  if (!isUniqueViolation(error, 'categories_user_name_key')) return error;

  return new ConflictError(
    `You already have a category called ${name ?? 'that'}. ` +
      'If it is archived, restore it instead of creating a second one.',
    [{ field: 'name', issue: 'is already used by one of your categories' }],
  );
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; constraint_name?: unknown };
  return candidate.code === '23505' && candidate.constraint_name === constraint;
}

function isForeignKeyViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  return (error as { code?: unknown }).code === '23503';
}
