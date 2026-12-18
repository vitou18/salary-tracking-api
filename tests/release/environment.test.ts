import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

/**
 * The app as it is actually deployed. Run by vitest.release.config.ts, which
 * sets `ENVIRONMENT=staging`; the main suite runs everything as `development`
 * and so cannot see any of this.
 *
 * **Why this file exists.** `diagnosticsRouter.use(developmentOnly)` added a
 * middleware to a router mounted with no path prefix, so outside development it
 * ran for every request under `/api/v1` and answered 403 to all of them --
 * login included. In development the guard calls `next()` whatever the path, so
 * 315 passing tests said nothing about it. The first deploy to staging would
 * have been a completely dead API.
 *
 * So the rule these tests encode is: outside development, every route must
 * still answer *as itself*. A 403 from something that is not the CSRF guard is
 * the bug coming back.
 *
 * Nothing here needs a database: each path is refused (or validated) before any
 * query runs.
 */

const CSRF = { 'x-requested-with': 'salary-tracking' };

interface ErrorBody {
  error: { code: string; message: string };
}

describe('routes outside development', () => {
  it('answers an unknown path with 404, not with another route\u2019s guard', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/nope');
    const body = await response.json<ErrorBody>();

    expect(response.status).toBe(404);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('answers a protected route with 401 when there is no session', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/expenses');
    const body = await response.json<ErrorBody>();

    expect(response.status).toBe(401);
    expect(body.error.code).toBe('SESSION_EXPIRED');
  });

  it('lets a public route reach its own validation', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...CSRF },
      body: JSON.stringify({}),
    });
    const body = await response.json<ErrorBody>();

    // 422 means the request got as far as the login schema. A 403 here is the
    // regression: the request never reached the route at all.
    expect(response.status).toBe(422);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('still refuses a write with no CSRF header, and says which guard did it', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = await response.json<ErrorBody>();

    expect(response.status).toBe(403);
    // The one 403 that is meant to be here. Named explicitly so this test
    // cannot pass on a 403 from somewhere else.
    expect(body.error.code).toBe('CSRF_FAILED');
  });

  it('reports its own environment on /health', async () => {
    const response = await SELF.fetch('https://api.test/health');
    const body = await response.json<{ data: { environment: string } }>();

    expect(body.data.environment).toBe('staging');
  });
});

describe('development-only routes', () => {
  it('refuses the PBKDF2 probe', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/pbkdf2');
    const body = await response.json<ErrorBody>();

    expect(response.status).toBe(403);
    expect(body.error.message).toBe('Diagnostics are only available in development.');
  });

  it('refuses the test-email probe, which would otherwise send real mail', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/test-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...CSRF },
      body: JSON.stringify({ to: 'nobody@example.com' }),
    });
    const body = await response.json<ErrorBody>();

    expect(response.status).toBe(403);
    expect(body.error.message).toBe('Diagnostics are only available in development.');
  });
});

describe('security headers outside development', () => {
  it('still sets the headers that do not depend on the environment', async () => {
    const response = await SELF.fetch('https://api.test/health');

    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(response.headers.get('X-Powered-By')).toBeNull();
  });

  /**
   * HSTS is deliberately production-only (src/app.ts), so staging does not
   * carry it. Asserted rather than left implicit, because "staging has no HSTS"
   * should be a decision somebody made, not something nobody noticed.
   */
  it('does not send HSTS in staging', async () => {
    const response = await SELF.fetch('https://api.test/health');
    expect(response.headers.get('Strict-Transport-Security')).toBeNull();
  });
});
