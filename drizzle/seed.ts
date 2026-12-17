/**
 * `pnpm db:seed` -- one demo user with a month of spending, for development
 * (PLAN phase 1.3).
 *
 * Runs in Node as the database **owner**, which bypasses row-level security,
 * so the inserts below need no `app.user_id`. That is also why it refuses to
 * run against production.
 *
 * Re-running replaces the demo user, so the data is the same every time and
 * the M7 dashboard test ("numbers match the database for the demo month") has
 * something fixed to assert against.
 */
import { existsSync } from 'node:fs';
import process from 'node:process';
import postgres from 'postgres';
import { hashPassword } from '../src/lib/password';
import { DEFAULT_CATEGORIES } from './schema/categories';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const DEMO_EMAIL = 'demo@salary-tracking.local';
const DEMO_PASSWORD = 'demo-password-1234';
const DEMO_NAME = 'Demo User';
const DEMO_TIMEZONE = 'Asia/Phnom_Penh';

/** Low: the seed is for development, and it hashes once. */
const SEED_ITERATIONS = 100_000;

/** What the demo user earns, per currency. */
const DEFAULT_USD = '1200.00';
const DEFAULT_KHR = '2000000.00';

interface SeedExpense {
  category: string;
  name: string;
  currency: 'USD' | 'KHR';
  amount: string;
  /** Day of the demo month. */
  day: number;
  /** Local time of day, to exercise timezone handling. */
  time: string;
  paymentMethod: 'cash' | 'card' | 'bank' | 'other';
  note?: string;
}

/**
 * A month that is deliberately uneven: a few heavy days, one category well over
 * its budget, and two rows that sit either side of midnight so the "23:59 and
 * 00:01 land on the right day in Asia/Phnom_Penh" test in PLAN 6.3 has real
 * data to check.
 */
const SEED_EXPENSES: SeedExpense[] = [
  {
    category: 'Housing',
    name: 'Monthly rent',
    currency: 'USD',
    amount: '350.00',
    day: 1,
    time: '09:00',
    paymentMethod: 'bank',
  },
  {
    category: 'Utilities',
    name: 'Electricity',
    currency: 'USD',
    amount: '42.50',
    day: 3,
    time: '10:15',
    paymentMethod: 'bank',
  },
  {
    category: 'Utilities',
    name: 'Internet',
    currency: 'USD',
    amount: '18.00',
    day: 3,
    time: '10:20',
    paymentMethod: 'bank',
  },
  {
    category: 'Food',
    name: 'Coffee',
    currency: 'USD',
    amount: '2.50',
    day: 2,
    time: '07:45',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Coffee',
    currency: 'USD',
    amount: '2.50',
    day: 5,
    time: '07:50',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Coffee and pastry',
    currency: 'USD',
    amount: '4.75',
    day: 9,
    time: '08:05',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Market vegetables',
    currency: 'KHR',
    amount: '32000.00',
    day: 2,
    time: '17:30',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Market fish',
    currency: 'KHR',
    amount: '45000.00',
    day: 6,
    time: '17:10',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Lunch with colleagues',
    currency: 'USD',
    amount: '12.00',
    day: 11,
    time: '12:30',
    paymentMethod: 'card',
    note: 'Split four ways',
  },
  {
    category: 'Food',
    name: 'Groceries',
    currency: 'USD',
    amount: '64.20',
    day: 14,
    time: '18:40',
    paymentMethod: 'card',
  },
  {
    category: 'Food',
    name: 'Street food',
    currency: 'KHR',
    amount: '12000.00',
    day: 15,
    time: '19:15',
    paymentMethod: 'cash',
  },
  {
    category: 'Transport',
    name: 'Motorbike fuel',
    currency: 'USD',
    amount: '6.00',
    day: 4,
    time: '08:30',
    paymentMethod: 'cash',
  },
  {
    category: 'Transport',
    name: 'Motorbike fuel',
    currency: 'USD',
    amount: '6.00',
    day: 12,
    time: '08:30',
    paymentMethod: 'cash',
  },
  {
    category: 'Transport',
    name: 'Tuk-tuk',
    currency: 'KHR',
    amount: '8000.00',
    day: 12,
    time: '21:40',
    paymentMethod: 'cash',
  },
  {
    category: 'Health',
    name: 'Pharmacy',
    currency: 'USD',
    amount: '9.80',
    day: 8,
    time: '16:00',
    paymentMethod: 'cash',
  },
  {
    category: 'Other',
    name: 'Phone top-up',
    currency: 'USD',
    amount: '5.00',
    day: 7,
    time: '13:00',
    paymentMethod: 'cash',
  },
  {
    category: 'Other',
    name: 'Gift',
    currency: 'USD',
    amount: '25.00',
    day: 18,
    time: '15:20',
    paymentMethod: 'card',
    note: "Colleague's wedding",
  },

  // A heavy day, so the daily-limit alert has something to fire on.
  {
    category: 'Food',
    name: 'Family dinner',
    currency: 'USD',
    amount: '48.00',
    day: 20,
    time: '19:30',
    paymentMethod: 'card',
  },
  {
    category: 'Other',
    name: 'New headphones',
    currency: 'USD',
    amount: '39.00',
    day: 20,
    time: '20:10',
    paymentMethod: 'card',
  },

  // Either side of midnight, local time. In Asia/Phnom_Penh (UTC+7) both are
  // on 22 and 23 August for the user, but 22:59Z and 17:01Z in UTC -- which is
  // exactly what PLAN 6.3 asks to be tested.
  {
    category: 'Food',
    name: 'Late night noodles',
    currency: 'KHR',
    amount: '15000.00',
    day: 22,
    time: '23:59',
    paymentMethod: 'cash',
  },
  {
    category: 'Food',
    name: 'Early breakfast',
    currency: 'KHR',
    amount: '10000.00',
    day: 23,
    time: '00:01',
    paymentMethod: 'cash',
  },
];

/** The demo month: the first of the current month. */
function demoMonth(): string {
  const now = new Date();
  const month = `${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  return `${now.getUTCFullYear()}-${month}-01`;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env and fill in the owner connection string.',
    );
  }

  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

  try {
    // A demo account with a published password has no business in production.
    // Checking the server rather than a local flag means the guard cannot be
    // sidestepped by a mistyped NODE_ENV.
    const [guard] = await sql<{ database: string; is_production: boolean }[]>`
      select
        current_database() as database,
        coalesce(current_setting('app.environment', true) = 'production', false) as is_production
    `;

    if (guard?.is_production) {
      throw new Error('Refusing to seed: this database reports app.environment = production.');
    }

    const month = demoMonth();
    // No pepper: the seed runs in Node, outside the Worker that holds the secret.
    // The demo account is for development only, so the hash is never used to
    // protect anything real -- and signing in as it needs PASSWORD_PEPPER unset
    // locally, which is the default for a fresh clone.
    const passwordHash = await hashPassword(DEMO_PASSWORD, { iterations: SEED_ITERATIONS });

    await sql.begin(async (tx) => {
      // Replace rather than merge, so the data is identical on every run.
      // Everything else cascades from the user row.
      await tx`delete from users where email = ${DEMO_EMAIL}`;

      const [user] = await tx<{ id: string }[]>`
        insert into users (email, password_hash, full_name, default_currency, language, timezone)
        values (${DEMO_EMAIL}, ${passwordHash}, ${DEMO_NAME}, 'USD', 'en', ${DEMO_TIMEZONE})
        returning id
      `;

      if (!user) throw new Error('Could not create the demo user.');

      const categoryIds = new Map<string, string>();
      for (const category of DEFAULT_CATEGORIES) {
        const [row] = await tx<{ id: string }[]>`
          insert into categories (user_id, name, color, sort_order)
          values (${user.id}, ${category.name}, ${category.color}, ${category.sortOrder})
          returning id
        `;
        if (!row) throw new Error(`Could not create category ${category.name}.`);
        categoryIds.set(category.name, row.id);
      }

      // Food is given a budget the seed data deliberately blows through, so the
      // category-over-budget alert (M9) has something to report.
      await tx`
        update categories
        set monthly_budget = '120.00', budget_currency = 'USD'
        where user_id = ${user.id} and name = 'Food'
      `;

      await tx`
        insert into income_settings (user_id, mode, default_usd, default_khr, payday)
        values (${user.id}, 'fixed', ${DEFAULT_USD}, ${DEFAULT_KHR}, 25)
      `;

      await tx`
        insert into alert_settings (user_id, daily_limit_mode, monthly_threshold_pct)
        values (${user.id}, 'auto', 80)
      `;

      for (const expense of SEED_EXPENSES) {
        const categoryId = categoryIds.get(expense.category);
        if (!categoryId) throw new Error(`Unknown seed category ${expense.category}.`);

        const day = String(expense.day).padStart(2, '0');
        const localTimestamp = `${month.slice(0, 8)}${day} ${expense.time}:00`;

        await tx`
          insert into expenses
            (user_id, category_id, name, currency, amount, spent_at, payment_method, note)
          values (
            ${user.id},
            ${categoryId},
            ${expense.name},
            ${expense.currency},
            ${expense.amount},
            -- Written as a local wall-clock time in the user's timezone, so the
            -- stored instant is what they would have meant.
            ${localTimestamp}::timestamp at time zone ${DEMO_TIMEZONE},
            ${expense.paymentMethod},
            ${expense.note ?? null}
          )
        `;
      }

      // One active repeat, so the Cron Trigger job (M6) has work to find.
      await tx`
        insert into recurring_expenses
          (user_id, category_id, name, currency, amount, day_of_month, payment_method, active)
        values (
          ${user.id},
          ${categoryIds.get('Housing')!},
          'Monthly rent',
          'USD',
          '350.00',
          1,
          'bank',
          true
        )
      `;

      console.log(`Seeded ${DEMO_EMAIL} into ${guard?.database ?? 'the database'}`);
      console.log(`  password:   ${DEMO_PASSWORD}`);
      console.log(`  month:      ${month}`);
      console.log(`  categories: ${DEFAULT_CATEGORIES.length}`);
      console.log(`  expenses:   ${SEED_EXPENSES.length}`);
    });
  } finally {
    await sql.end();
  }
}

await main();
