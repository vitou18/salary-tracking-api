import { SELF, env } from 'cloudflare:test';
import { withConnection, withUser, type Sql } from '../../src/lib/db';
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  SESSION_COOKIE_NAME,
} from '../../src/config/constants';

/**
 * Shared client for the end-to-end suites. Every request goes through
 * `SELF.fetch`, so each test exercises the real Worker: inbound fetch, Express,
 * Postgres through Hyperdrive, and back.
 *
 * Not a `.test.ts` file, so Vitest does not try to collect it.
 */

const bindings = env as unknown as { HAS_TEST_DATABASE?: string; HYPERDRIVE: Hyperdrive };

/** Whether the suite was started with TEST_DATABASE_URL set. */
export const hasDatabase = bindings.HAS_TEST_DATABASE === 'true';

export const ORIGIN = 'http://localhost:5173';
export const API = 'https://api.test/api/v1';

/** Long enough for the 12-character rule, and the same everywhere. */
export const PASSWORD = 'a-long-enough-password';

/**
 * A fresh caller address per request.
 *
 * `AUTH_RATE_LIMITER` is bound in the test pool and really does allow only ten
 * attempts a minute per IP, so a suite that looked like one caller would spend
 * its budget after a handful of tests and the rest would get 429. Each request
 * therefore arrives from its own address, which is also what the suites mean:
 * these are separate people signing up, not one person retrying.
 *
 * `cf-connecting-ip` is the header the edge sets and `clientIp()` reads.
 * 10.0.0.0/8 is private, so no value here can be mistaken for a real address.
 */
export function freshIp(): string {
  const octet = (): number => Math.floor(Math.random() * 256);
  return `10.${octet()}.${octet()}.${octet()}`;
}

export interface Call {
  method?: string;
  body?: unknown;
  cookie?: string;
  /** Leave the CSRF header off, to prove it is required. */
  omitCsrf?: boolean;
  origin?: string | null;
  /** Pass the same address twice to share a rate-limit budget on purpose. */
  ip?: string;
}

export async function call(path: string, options: Call = {}): Promise<Response> {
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
export function sessionCookie(response: Response): { header: string; raw: string } {
  const raw = response.headers
    .getSetCookie()
    .find((line) => line.startsWith(`${SESSION_COOKIE_NAME}=`));

  if (!raw) throw new Error(`no ${SESSION_COOKIE_NAME} cookie on the response`);

  const end = raw.indexOf(';');
  return { header: raw.slice(0, end === -1 ? undefined : end), raw };
}

export function connect<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
  return withConnection(bindings.HYPERDRIVE.connectionString, fn);
}

export interface Registered {
  id: string;
  email: string;
  cookie: string;
  raw: string;
}

/**
 * Tracks every address a suite created, so its `afterAll` can clear up after
 * itself whether or not the test that made the account passed.
 */
export class Accounts {
  private readonly emails = new Set<string>();

  uniqueEmail(label: string): string {
    const address = `${label}-${crypto.randomUUID()}@test.local`;
    this.emails.add(address);
    return address;
  }

  async register(label: string): Promise<Registered> {
    const email = this.uniqueEmail(label);

    const response = await call('/auth/register', {
      method: 'POST',
      body: { email, password: PASSWORD, fullName: `Test ${label}` },
    });

    if (response.status !== 201) {
      throw new Error(`register(${label}) answered ${response.status}: ${await response.text()}`);
    }

    const body = await response.json<{ data: { id: string } }>();
    const cookie = sessionCookie(response);

    return { id: body.data.id, email, cookie: cookie.header, raw: cookie.raw };
  }

  /**
   * Each account deletes itself, under its own `app.user_id`. Sessions,
   * categories, settings and spending all cascade from `users`.
   */
  async cleanUp(): Promise<void> {
    if (this.emails.size === 0 || !hasDatabase) return;

    await connect(async (sql) => {
      for (const email of this.emails) {
        const [account] = await sql<{ id: string }[]>`
          select id from auth_find_user_by_email(${email})
        `;
        if (!account) continue;

        await withUser(sql, account.id, async (tx) => {
          await tx`delete from users`;
        });
      }
    });

    this.emails.clear();
  }
}

/** Reads `{ data }` from a response, failing loudly on an error envelope. */
export async function data<T>(response: Response): Promise<T> {
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`expected a success envelope, got ${response.status}: ${text}`);
  }

  return (JSON.parse(text) as { data: T }).data;
}
