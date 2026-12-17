import { existsSync } from 'node:fs';
import process from 'node:process';
import { defineConfig } from 'drizzle-kit';

// Node 20.12+/22 built-in .env loader -- no dotenv dependency needed.
// In CI the variable is already in the environment and there is no .env file.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

/**
 * drizzle-kit runs in Node, not in the Worker, so it reads DATABASE_URL from
 * `.env`. That must be the database OWNER connection: migrations create
 * tables, grants and RLS policies, which `salary_app` is not allowed to do.
 */
const databaseUrl = process.env.DATABASE_URL;

/**
 * `generate` and `check` only read the schema files, so they must work on a
 * machine with no database at all -- regenerating a migration should never
 * require credentials. Only the commands that actually connect insist on a
 * usable URL.
 */
const CONNECTING_COMMANDS = ['migrate', 'push', 'pull', 'studio', 'export', 'up'];
const needsConnection = process.argv.some((argument) => CONNECTING_COMMANDS.includes(argument));

/**
 * Values that look like the template rather than a real connection string.
 * Without this check, an unfilled `.env` surfaces as a bare
 * `password authentication failed for user "postgres"`, which sends you looking
 * for a password problem instead of an unfinished setup step.
 */
const PLACEHOLDERS = [
  'PROJECT_REF',
  'OWNER_PASSWORD',
  'APP_PASSWORD',
  'REPLACE_WITH',
  'postgres:placeholder@',
];

function placeholderIn(url: string): string | undefined {
  return PLACEHOLDERS.find((marker) => url.includes(marker));
}

if (needsConnection) {
  if (!databaseUrl) {
    throw new Error(
      [
        'DATABASE_URL is not set.',
        '',
        'Copy .env.example to .env and set it to the database OWNER connection',
        'string -- migrations create tables, grants and RLS policies, which the',
        'salary_app role is not allowed to do.',
        '',
        'See docs/setup/infrastructure.md.',
      ].join('\n'),
    );
  }

  const placeholder = placeholderIn(databaseUrl);
  if (placeholder) {
    throw new Error(
      [
        `DATABASE_URL still contains the placeholder "${placeholder}".`,
        '',
        'Fill in .env with the real owner connection string for this environment:',
        'Supabase -> Project Settings -> Database -> Connection pooling, Session',
        'mode (port 5432). Not the direct host -- on the free plan it is IPv6 only.',
        '',
        'See docs/setup/infrastructure.md.',
      ].join('\n'),
    );
  }
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './drizzle/schema/index.ts',
  out: './drizzle/migrations',
  // Only the connecting commands read this, and those are the ones guarded above.
  dbCredentials: { url: databaseUrl ?? '' },
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
