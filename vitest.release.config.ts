import { defineConfig } from 'vitest/config';
import { workersTestConfig } from './vitest.shared';

/**
 * The deployed-shape suite: the same Worker, told it is `staging`.
 *
 * Only what differs between development and a real deployment belongs here --
 * env-conditional middleware, the headers HSTS adds, routes that are supposed
 * to disappear. Everything else stays in the main suite, which is faster and
 * does not need a pepper.
 *
 * `production` would behave identically; `staging` is used because it is the
 * environment a release actually passes through first.
 */
export default defineConfig(
  workersTestConfig({
    environment: 'staging',
    include: ['tests/release/**/*.test.ts'],
  }),
);
