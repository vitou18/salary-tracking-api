import { configDefaults, defineConfig } from 'vitest/config';
import { workersTestConfig } from './vitest.shared';

/**
 * The main suite, run as `development`. See vitest.shared.ts for what that
 * means and why it is a parameter.
 *
 * `tests/release/` is excluded: those assert how the app behaves when
 * `ENVIRONMENT` is *not* development, and vitest.release.config.ts runs them.
 * Vitest's own defaults are kept -- naming `exclude` replaces the list rather
 * than adding to it, which would put node_modules back in scope.
 */
export default defineConfig(
  workersTestConfig({
    environment: 'development',
    include: ['tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'tests/release/**'],
  }),
);
