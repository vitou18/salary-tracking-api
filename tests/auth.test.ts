import { SELF, env } from 'cloudflare:test';
import { afterAll, describe, expect, it } from 'vitest';
import { withConnection, withUser, type Sql } from '../src/lib/db';
import { sha256Hex } from '../src/lib/password';
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE, SESSION_COOKIE_NAME } from '../src/config/constants';

/**
 * PLAN 2.3: register -> login -> logout; the reset flow; tokens never appear in
 * a response body; the cookie's flags; a request without the CSRF header
 * refused; an expired cookie; two users isolated.
 *
 * Everything goes through `SELF.fetch`, so each assertion is about the real
 * Worker: inbound fetch, Express, Postgres through Hyperdrive, and back.
 *
 * The guard tests need no database -- they are refused before any query -- so
 * they always run. The flow tests need one:
 *
 *     TEST_DATABASE_URL="postgresql://salary_app:...@host:5432/postgres" pnpm test
 */

const bindings = env as unknown as { HAS_TEST_DATABASE?: string; HYPERDRIVE: Hyperdrive };
const hasDatabase = bindings.HAS_TEST_DATABASE === 'true';

const ORIGIN = 'http://localhost:5173';
const API = 'https://api.test/api/v1';
const PASSWORD = 'a-long-enough-password';

/** Addresses created by this file, so `afterAll` can clear up after itself. */
const created = new Set<string>();

function uniqueEmail(label: string): string {
  const address = `auth-${label}-${crypto.randomUUID()}@test.local`;
  created.add(address);
  return address;
}

/**
 * A fresh caller address per request.
 *
 * `AUTH_RATE_LIMITER` is bound in the test pool and really does allow only ten
 * attempts a minute per IP, so a suite that looked like one caller would spend
 * its budget after a handful of tests and the rest would get 429. Each request
 * therefore arrives from its own address, which is also what the suite means:
 * these are separate people signing up, not one person retrying.
 *
 * `cf-connecting-ip` is the header the edge sets and `clientIp()` reads.
 * 10.0.0.0/8 is private, so no value here can be mistaken for a real address.
 */
function freshIp(): string {
  const octet = (): number => Math.floor(Math.random() * 256);
  return `10.${octet()}.${octet()}.${octet()}`;
}

interface Call {
  method?: string;
  body?: unknown;
  cookie?: string;
  /** Leave the CSRF header off, to prove it is required. */
  omitCsrf?: boolean;
  origin?: string | null;
  /** Pass the same address twice to share a rate-limit budget on purpose. */
  ip?: string;
}

async function call(path: string, options: Call = {}): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers = new Headers();

  if (options.origin !== null) headers.set('Origin', options.origin ?? ORIGIN);
  if (!options.omitCsrf) headers.set(CSRF_HEADER_NAME, CSRF_HEADER_VALUE);
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  headers.set('CF-Connecting-IP', options.ip ?? freshIp());

  return SELF.fetch(`${API}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

/** The `st_session` cookie as a `Cookie` header, plus the raw Set-Cookie line. */
function sessionCookie(response: Response): { header: string; raw: string } {
  const raw = response.headers
    .getSetCookie()
    .find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));

  if (!raw) throw new Error(`no ${SESSION_COOKIE_NAME} cookie on the response`);

  const value = raw.slice(0, raw.indexOf(';') === -1 ? undefined : raw.indexOf(';'));
  return { header: value, raw };
}

function connect<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
  return withConnection(bindings.HYPERDRIVE.connectionString, fn);
}

interface Registered {
  id: string;
  email: string;
  cookie: string;
  raw: string;
}

async function registerUser(label: string): Promise<Registered> {
  const email = uniqueEmail(label);

  const response = await call('/auth/register', {
    method: 'POST',
    body: { email, password: PASSWORD, fullName: `Test ${label}` },
  });

  expect(response.status).toBe(201);

  const body = await response.json<{ data: { id: string } }>();
  const cookie = sessionCookie(response);

  return { id: body.data.id, email, cookie: cookie.header, raw: cookie.raw };
}

// ---------------------------------------------------------------------------
// Guards: refused before anything reaches Postgres, so these always run.
// ---------------------------------------------------------------------------

describe('CSRF', () => {
  it('refuses a state-changing request without the header', async () => {
    const response = await call('/auth/login', {
      method: 'POST',
      body: { email: 'someone@test.local', password: PASSWORD },
      omitCsrf: true,
    });

    expect(response.status).toBe(403);
    const body = await response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('CSRF_FAILED');
  });

  it('refuses a state-changing request from an origin that is not allowed', async () => {
    const response = await call('/auth/login', {
      method: 'POST',
      body: { email: 'someone@test.local', password: PASSWORD },
      origin: 'https://evil.example',
    });

    expect(response.status).toBe(403);
    const body = await response.json<{ error: { code: string; message: string } }>();
    expect(body.error.code).toBe('CSRF_FAILED');
    // The rejected origin is logged, never echoed back into the body.
    expect(body.error.message).not.toContain('evil.example');
  });

  it('allows a client that sends no Origin at all, as long as it sends the header', async () => {
    // curl, the UI team's .http files, a mobile app: nobody else can make them
    // send the cookie, so there is no confused deputy to protect against. The
    // reply should be about the request, not about CSRF.
    const response = await call('/auth/login', {
      method: 'POST',
      body: { email: 'someone@test.local', password: 'short' },
      origin: null,
    });

    expect(response.status).not.toBe(403);
  });

  it('does not stand in the way of a GET', async () => {
    const response = await call('/auth/sessions', { omitCsrf: true });

    // 401 because there is no cookie -- not 403.
    expect(response.status).toBe(401);
  });
});

describe('validation', () => {
  it('refuses a password that is too short, naming the field', async () => {
    const response = await call('/auth/register', {
      method: 'POST',
      body: { email: 'someone@test.local', password: 'short', fullName: 'Someone' },
    });

    expect(response.status).toBe(422);
    const body = await response.json<{
      error: { code: string; details: { field: string; issue: string }[] };
    }>();

    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toContainEqual({
      field: 'password',
      issue: 'must be at least 12 characters',
    });
  });

  it('refuses a password containing the email address', async () => {
    const response = await call('/auth/register', {
      method: 'POST',
      body: {
        email: 'dara.sok@test.local',
        password: 'dara.sok-is-my-password',
        fullName: 'Dara Sok',
      },
    });

    expect(response.status).toBe(422);
    const body = await response.json<{ error: { details: { field: string }[] } }>();
    expect(body.error.details.map((detail) => detail.field)).toContain('password');
  });

  it('refuses an unknown field rather than ignoring it', async () => {
    const response = await call('/auth/register', {
      method: 'POST',
      body: {
        email: 'someone@test.local',
        password: PASSWORD,
        fullName: 'Someone',
        isAdmin: true,
      },
    });

    expect(response.status).toBe(422);
  });
});

describe('the auth rate limit', () => {
  it('cuts one address off after ten attempts a minute', async () => {
    const ip = freshIp();

    // A body that fails validation, so this never reaches Postgres: the
    // per-IP limit runs before the body is checked, which is the point -- an
    // attacker should not be able to spend the database's time either.
    const attempt = (): Promise<Response> =>
      call('/auth/login', { method: 'POST', body: { email: 'not-an-email' }, ip });

    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await attempt()).status);

    expect(statuses.filter((status) => status === 422)).toHaveLength(10);
    expect(statuses.at(-1)).toBe(429);
  });

  it('counts each address separately', async () => {
    const response = await call('/auth/login', {
      method: 'POST',
      body: { email: 'not-an-email' },
    });

    // A different address, so the budget just spent above is not this one's.
    expect(response.status).toBe(422);
  });
});

describe('an unauthenticated request', () => {
  it('gets 401 on a private route with no cookie', async () => {
    const response = await call('/auth/sessions');

    expect(response.status).toBe(401);
    const body = await response.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('SESSION_EXPIRED');
  });

  it('gets 401 for a cookie this API did not sign, without a database lookup', async () => {
    const response = await call('/auth/sessions', {
      cookie: `${SESSION_COOKIE_NAME}=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbb`,
    });

    expect(response.status).toBe(401);
  });

  it('is told to drop the cookie it sent', async () => {
    const response = await call('/auth/sessions', {
      cookie: `${SESSION_COOKIE_NAME}=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbb`,
    });

    const cleared = response.headers
      .getSetCookie()
      .find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));

    expect(cleared).toBeDefined();
    // An empty value with an expiry in the past is how a cookie is deleted.
    expect(cleared).toMatch(new RegExp(`^${SESSION_COOKIE_NAME}=;`));
  });
});

// ---------------------------------------------------------------------------
// Flows: these need a real database.
// ---------------------------------------------------------------------------

describe.skipIf(!hasDatabase)('auth flows', () => {
  afterAll(async () => {
    if (created.size === 0) return;

    // Each account deletes itself, under its own `app.user_id`; sessions,
    // categories and settings cascade.
    await connect(async (sql) => {
      for (const email of created) {
        const [account] = await sql<{ id: string }[]>`
          select id from auth_find_user_by_email(${email})
        `;
        if (!account) continue;
        await withUser(sql, account.id, async (tx) => {
          await tx`delete from users`;
        });
      }
    });
  });

  it('registers, signs in and signs out again', async () => {
    const email = uniqueEmail('lifecycle');

    const registered = await call('/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, fullName: 'Lifecycle User' },
    });

    expect(registered.status).toBe(201);
    const profile = await registered.json<{ data: { id: string; email: string } }>();
    expect(profile.data.email).toBe(email);

    // Registering starts a session, so the new account is already signed in.
    const first = sessionCookie(registered);
    const whileSignedIn = await call('/auth/sessions', { cookie: first.header });
    expect(whileSignedIn.status).toBe(200);

    const signedIn = await call('/auth/login', {
      method: 'POST',
      body: { email, password: PASSWORD },
    });

    expect(signedIn.status).toBe(200);
    const second = sessionCookie(signedIn);
    expect(second.header).not.toBe(first.header);

    const signedOut = await call('/auth/logout', { method: 'POST', cookie: second.header });
    expect(signedOut.status).toBe(204);

    // The session row is gone, so the cookie no longer works.
    const afterLogout = await call('/auth/sessions', { cookie: second.header });
    expect(afterLogout.status).toBe(401);

    // ...but logging out of one device left the other signed in.
    const otherDevice = await call('/auth/sessions', { cookie: first.header });
    expect(otherDevice.status).toBe(200);
  });

  it('sets the cookie HttpOnly, Secure and SameSite=Strict', async () => {
    const user = await registerUser('cookie-flags');

    expect(user.raw).toMatch(/;\s*HttpOnly/i);
    expect(user.raw).toMatch(/;\s*Secure/i);
    expect(user.raw).toMatch(/;\s*SameSite=Strict/i);
    expect(user.raw).toMatch(/;\s*Path=\//i);
    // 30 days from now, give or take the round trip.
    expect(user.raw).toMatch(/;\s*Expires=/i);
  });

  it('never puts a token in a response body', async () => {
    const user = await registerUser('secrecy');

    const cookieToken = user.cookie.slice(`${SESSION_COOKIE_NAME}=`.length).split('.')[0] ?? '';
    expect(cookieToken.length).toBeGreaterThan(16);

    for (const response of [
      await call('/auth/login', {
        method: 'POST',
        body: { email: user.email, password: PASSWORD },
      }),
      await call('/auth/sessions', { cookie: user.cookie }),
    ]) {
      const text = await response.text();

      // The session token itself, which is the thing that would matter.
      expect(text).not.toContain(cookieToken);

      // And no field that could carry one tomorrow. Checking the field names
      // rather than the whole string, because an email address or a full name
      // is free text and may contain any word at all.
      const fields = JSON.parse(text) as { data: unknown };
      const rows = Array.isArray(fields.data) ? fields.data : [fields.data];
      for (const row of rows) {
        const keys = Object.keys(row as Record<string, unknown>).map((key) => key.toLowerCase());
        expect(keys).not.toContain('token');
        expect(keys).not.toContain('tokenhash');
        expect(keys).not.toContain('password');
        expect(keys).not.toContain('passwordhash');
      }
    }
  });

  it('answers a wrong password and an unknown address the same way', async () => {
    const user = await registerUser('same-answer');

    const wrongPassword = await call('/auth/login', {
      method: 'POST',
      body: { email: user.email, password: 'definitely-not-the-password' },
    });

    const unknownAddress = await call('/auth/login', {
      method: 'POST',
      body: { email: uniqueEmail('never-registered'), password: PASSWORD },
    });

    expect(wrongPassword.status).toBe(401);
    expect(unknownAddress.status).toBe(401);
    expect(await wrongPassword.json()).toEqual(await unknownAddress.json());
  });

  it('refuses a second account on the same address', async () => {
    const user = await registerUser('duplicate');

    const again = await call('/auth/register', {
      method: 'POST',
      body: { email: user.email.toUpperCase(), password: PASSWORD, fullName: 'Impostor' },
    });

    // Upper case, because `citext` makes the address case-insensitive.
    expect(again.status).toBe(409);
    const body = await again.json<{ error: { code: string } }>();
    expect(body.error.code).toBe('CONFLICT');
  });

  it('lists this device as current and signs another one out', async () => {
    const user = await registerUser('devices');

    const second = await call('/auth/login', {
      method: 'POST',
      body: { email: user.email, password: PASSWORD },
    });
    const secondCookie = sessionCookie(second).header;

    const listed = await call('/auth/sessions', { cookie: secondCookie });
    const body = await listed.json<{
      data: { id: string; current: boolean }[];
      meta: { total: number };
    }>();

    expect(body.meta.total).toBe(2);
    expect(body.data.filter((row) => row.current)).toHaveLength(1);

    const other = body.data.find((row) => !row.current);
    expect(other).toBeDefined();

    const revoked = await call(`/auth/sessions/${other?.id ?? ''}`, {
      method: 'DELETE',
      cookie: secondCookie,
    });
    expect(revoked.status).toBe(204);

    // The device that was signed out is out; the one that did it is still in.
    expect((await call('/auth/sessions', { cookie: user.cookie })).status).toBe(401);
    expect((await call('/auth/sessions', { cookie: secondCookie })).status).toBe(200);
  });

  it('refuses an expired cookie', async () => {
    const user = await registerUser('expired');

    await connect((sql) =>
      withUser(sql, user.id, async (tx) => {
        await tx`update sessions set expires_at = now() - interval '1 minute'`;
      }),
    );

    const response = await call('/auth/sessions', { cookie: user.cookie });
    expect(response.status).toBe(401);
  });

  it('keeps two users out of one another’s accounts', async () => {
    const a = await registerUser('isolation-a');
    const b = await registerUser('isolation-b');

    const aSessions = await call('/auth/sessions', { cookie: a.cookie });
    const aBody = await aSessions.json<{ data: { id: string }[]; meta: { total: number } }>();

    // Each sees exactly their own one session, not both.
    expect(aBody.meta.total).toBe(1);

    const bSessions = await call('/auth/sessions', { cookie: b.cookie });
    const bBody = await bSessions.json<{ data: { id: string }[] }>();
    expect(bBody.data[0]?.id).not.toBe(aBody.data[0]?.id);

    // B asking to delete A's session gets the same 404 as for a session that
    // does not exist -- the policy hid the row, and the answer does not admit
    // that it is there.
    const crossDelete = await call(`/auth/sessions/${aBody.data[0]?.id ?? ''}`, {
      method: 'DELETE',
      cookie: b.cookie,
    });
    expect(crossDelete.status).toBe(404);

    const invented = await call(`/auth/sessions/${crypto.randomUUID()}`, {
      method: 'DELETE',
      cookie: b.cookie,
    });
    expect(invented.status).toBe(404);
    expect(await crossDelete.json()).toEqual(await invented.json());

    // And A is still signed in.
    expect((await call('/auth/sessions', { cookie: a.cookie })).status).toBe(200);
  });

  describe('password reset', () => {
    it('answers the same for a known and an unknown address', async () => {
      const user = await registerUser('forgot-known');

      const known = await call('/auth/forgot-password', {
        method: 'POST',
        body: { email: user.email },
      });

      const unknown = await call('/auth/forgot-password', {
        method: 'POST',
        body: { email: uniqueEmail('forgot-unknown') },
      });

      expect(known.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(await known.json()).toEqual(await unknown.json());
    });

    it('leaves exactly one live token, however many times it is asked', async () => {
      const user = await registerUser('forgot-once');

      for (let i = 0; i < 3; i += 1) {
        const response = await call('/auth/forgot-password', {
          method: 'POST',
          body: { email: user.email },
        });
        expect(response.status).toBe(200);
      }

      const live = await connect((sql) =>
        withUser(
          sql,
          user.id,
          (tx) => tx<{ count: string }[]>`
            select count(*)::text as count from password_resets where used_at is null
          `,
        ),
      );

      expect(live[0]?.count).toBe('1');
    });

    it('sets the new password, ends every session, and works only once', async () => {
      const user = await registerUser('reset');

      // The emailed token never comes back to the caller, so the test plants a
      // row the way the service would: only the SHA-256 is stored.
      const token = 'reset-token-for-the-test-aaaaaaaaaaaa';
      await connect((sql) =>
        withUser(sql, user.id, async (tx) => {
          await tx`delete from password_resets where used_at is null`;
          await tx`
            insert into password_resets (user_id, token_hash, expires_at)
            values (${user.id}, ${await sha256Hex(token)}, now() + interval '30 minutes')
          `;
        }),
      );

      const newPassword = 'a-brand-new-long-password';

      const reset = await call('/auth/reset-password', {
        method: 'POST',
        body: { token, password: newPassword },
      });
      expect(reset.status).toBe(204);

      // Every session is gone, including the one that was open.
      expect((await call('/auth/sessions', { cookie: user.cookie })).status).toBe(401);

      // The old password no longer works and the new one does.
      const withOld = await call('/auth/login', {
        method: 'POST',
        body: { email: user.email, password: PASSWORD },
      });
      expect(withOld.status).toBe(401);

      const withNew = await call('/auth/login', {
        method: 'POST',
        body: { email: user.email, password: newPassword },
      });
      expect(withNew.status).toBe(200);

      // The link is one-time.
      const again = await call('/auth/reset-password', {
        method: 'POST',
        body: { token, password: 'yet-another-long-password' },
      });
      expect(again.status).toBe(401);
    });

    it('refuses an expired token', async () => {
      const user = await registerUser('reset-expired');

      const token = 'expired-token-for-the-test-bbbbbbbbbbbb';
      await connect((sql) =>
        withUser(sql, user.id, async (tx) => {
          await tx`delete from password_resets where used_at is null`;
          await tx`
            insert into password_resets (user_id, token_hash, expires_at)
            values (${user.id}, ${await sha256Hex(token)}, now() - interval '1 minute')
          `;
        }),
      );

      const response = await call('/auth/reset-password', {
        method: 'POST',
        body: { token, password: 'a-perfectly-good-password' },
      });

      expect(response.status).toBe(401);
    });
  });
});

describe.skipIf(hasDatabase)('auth flows (skipped)', () => {
  it('needs TEST_DATABASE_URL to run', () => {
    expect(hasDatabase).toBe(false);
  });
});
