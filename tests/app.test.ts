import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

/**
 * End-to-end through the real Worker: inbound fetch -> httpServerHandler ->
 * node:http -> Express. If `SELF.fetch` answers at all, PLAN 0.3's main
 * question -- does Express run on Workers -- is answered.
 *
 * Nothing here asserts on database state. `/health` is allowed to report either
 * way, because the suite runs without TEST_DATABASE_URL by default.
 */

const ALLOWED_ORIGIN = 'http://localhost:5173';

describe('GET /health', () => {
  it('answers through the whole stack with the status envelope', async () => {
    const response = await SELF.fetch('https://api.test/health');

    // 200 with a database, 503 without one -- both are correct answers, and
    // which one it is depends on how the suite was started.
    expect([200, 503]).toContain(response.status);

    const body = await response.json<{
      data: { status: string; database: string; environment: string; databaseLatencyMs: number };
    }>();

    expect(body.data.environment).toBe('development');
    expect(['ok', 'degraded']).toContain(body.data.status);
    expect(['ok', 'error']).toContain(body.data.database);
    expect(body.data.databaseLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a database failure as 503, not as a cheerful 200', async () => {
    const response = await SELF.fetch('https://api.test/health');
    const body = await response.json<{ data: { database: string } }>();

    expect(response.status).toBe(body.data.database === 'ok' ? 200 : 503);
  });

  it('carries a request id the UI can quote back', async () => {
    const response = await SELF.fetch('https://api.test/health');
    expect(response.headers.get('X-Request-Id')).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
  });
});

describe('security headers', () => {
  it('forbids the browser from loading anything the API returns', async () => {
    const response = await SELF.fetch('https://api.test/health');

    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(response.headers.get('X-Powered-By')).toBeNull();
  });
});

describe('CORS', () => {
  it('allows the configured origin with credentials', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/anything', {
      method: 'OPTIONS',
      headers: {
        Origin: ALLOWED_ORIGIN,
        'Access-Control-Request-Method': 'POST',
      },
    });

    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Requested-With');
  });

  it('does not allow an origin that is not configured', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/anything', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'POST',
      },
    });

    // No allow-origin header means the browser refuses to hand over the result.
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('errors', () => {
  it('returns the PLAN section 7 envelope for an unknown path', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/does-not-exist');

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'That endpoint does not exist.' },
    });
  });

  // These four send `X-Requested-With` because the CSRF check runs before the
  // body parser, so without it they would all be a 403 about CSRF rather than
  // the body error each one is testing. tests/auth.test.ts covers that check.
  it('rejects a body that is not valid JSON', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/test-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'salary-tracking' },
      body: '{not json',
    });

    expect(response.status).toBe(400);
    const body = await response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('BAD_REQUEST');
  });

  it('rejects a body that is not JSON at all', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/test-email', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Requested-With': 'salary-tracking' },
      body: 'hello',
    });

    expect(response.status).toBe(415);
  });

  it('rejects a body over the 64 KiB limit', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/test-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'salary-tracking' },
      body: JSON.stringify({ to: `${'a'.repeat(70_000)}@example.com` }),
    });

    expect(response.status).toBe(413);
  });

  it('reports every bad field at once, with field and issue', async () => {
    const response = await SELF.fetch('https://api.test/api/v1/diagnostics/test-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'salary-tracking' },
      body: JSON.stringify({ to: 'not-an-email' }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'One or more values are not valid.',
        details: [{ field: 'to', issue: 'Invalid email' }],
      },
    });
  });
});

describe('diagnostics', () => {
  it('measures PBKDF2 on the runtime it will actually run on', async () => {
    const response = await SELF.fetch(
      'https://api.test/api/v1/diagnostics/pbkdf2?iterations=10000&samples=1',
    );

    expect(response.status).toBe(200);
    const body = await response.json<{
      data: { iterations: number; verifyMsMedian: number };
    }>();

    expect(body.data.iterations).toBe(10_000);
    expect(body.data.verifyMsMedian).toBeGreaterThan(0);
  });

  it('refuses an iteration count outside the allowed range', async () => {
    const response = await SELF.fetch(
      'https://api.test/api/v1/diagnostics/pbkdf2?iterations=10&samples=1',
    );

    expect(response.status).toBe(422);
  });
});
