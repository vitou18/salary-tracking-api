/// <reference types="@cloudflare/vitest-pool-workers/types" />

// Brings in `cloudflare:test` (SELF, env, ...) for the test files only, so the
// Worker's own sources cannot accidentally import test-time globals.
