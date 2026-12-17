import process from 'node:process';
import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-pool-workers';

/**
 * Tests run inside the Workers runtime (PLAN section 3), not in Node, so what
 * passes here is what will work in production: the same WebCrypto, the same
 * module resolution, the same global-scope restrictions.
 *
 * Integration tests drive the real Worker through `SELF.fetch()` from
 * `cloudflare:test` rather than Supertest. Supertest needs a Node http server
 * it can bind to, which means importing `src/app.ts` in Node -- and that fails
 * on `cloudflare:workers`. `SELF` exercises the whole stack end to end,
 * including httpServerHandler, which is the part worth testing.
 */

/**
 * Point the tests at a real database with
 * `TEST_DATABASE_URL=... pnpm test`; the `salary_app` role is the right one to
 * use, so the suite exercises row-level security the way production does.
 *
 * Without it the binding points at a closed port: tests that do not touch the
 * database still run, and database-backed ones fail fast rather than silently
 * reading somebody's real data.
 *
 * This has to be set here, before the plugin loads `wrangler.toml`. Wrangler
 * resolves the Hyperdrive binding while parsing the config, and it reads this
 * only from the real process environment -- the same reason `scripts/dev.mjs`
 * exists.
 */
const HYPERDRIVE_KEY = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE';
const UNREACHABLE = 'postgresql://salary_app:unset@127.0.0.1:1/postgres';

process.env[HYPERDRIVE_KEY] ??= process.env.TEST_DATABASE_URL ?? UNREACHABLE;

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.toml' },
      miniflare: {
        compatibilityFlags: ['nodejs_compat'],
        bindings: {
          ENVIRONMENT: 'development',
          APP_ORIGIN: 'http://localhost:5173',
          APP_BASE_URL: 'http://localhost:5173',
          LOG_LEVEL: 'error',
          // Kept low so the suite stays quick; the cost of a production count
          // is measured in docs/setup/runtime-measurements.md.
          PBKDF2_ITERATIONS: '10000',
          SESSION_COOKIE_SECRET: 'test-only-session-cookie-secret-0123456789',
          // Tests cannot read process.env from inside the Worker, so whether a
          // real database was supplied is passed in as a binding.
          HAS_TEST_DATABASE: process.env.TEST_DATABASE_URL ? 'true' : 'false',
        },
      },
    }),
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    /**
     * Database-backed tests talk to a real Postgres, and the default 5 s is not
     * enough when that database is on another continent: a connect plus one
     * query to eu-west-1 from south-east Asia measured ~1.8 s, almost all of it
     * the TLS handshake, and the row-level security setup runs several
     * statements in sequence.
     *
     * It is worse than that for the end-to-end auth tests, which go through
     * `SELF.fetch`: locally, Hyperdrive has no pool and opens a fresh
     * connection per request, so every single call pays the handshake again.
     * Registering an account is one connection plus six statements, and a test
     * that registers two users and then exercises both runs to about 30 s.
     *
     * Production does not pay this: Hyperdrive keeps warm connections at the
     * edge, so a request pays query round trips but not the handshake. The
     * figures above are the argument for moving the database to a region near
     * its users rather than for raising this number again.
     */
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
