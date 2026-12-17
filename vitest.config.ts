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
     * Database-backed tests talk to a real Postgres over the network, and the
     * default 5 s is tight for an end-to-end test that goes through
     * `SELF.fetch`: locally, Hyperdrive has no pool and opens a fresh
     * connection per request, so every call pays the TLS handshake again, and
     * registering an account is one connection plus six statements.
     *
     * 15 s is generous against the dev project in `ap-southeast-1`, where a
     * connect-plus-query measures 133-284 ms and a warm query 26-35 ms. It was
     * 60 s while that project was in `eu-west-1`, at 1,790-2,035 ms a
     * connection -- which is what moving the region bought: the whole suite
     * went from 205 s to 42 s.
     *
     * If these start timing out again, the database has moved away from its
     * users; raising the number is treating the symptom.
     */
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
