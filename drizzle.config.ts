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

if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is not set. Copy .env.example to .env and fill in the owner connection string.',
  );
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './drizzle/schema/index.ts',
  out: './drizzle/migrations',
  dbCredentials: { url: databaseUrl },
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
