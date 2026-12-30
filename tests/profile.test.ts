import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Accounts, PASSWORD, call, data, hasDatabase, sessionCookie } from './helpers/api';
import type { Registered } from './helpers/api';
import type { UserResponse } from '../src/modules/auth/auth.schema';
import type { ExpenseResponse } from '../src/modules/expenses/expenses.schema';
import type { CategoryResponse } from '../src/modules/categories/categories.schema';

/**
 * PLAN 10.3: "values saved and returned". Saved is the word that matters -- each
 * change is read back through a *second* request, so a handler that echoed its
 * own input without writing anything would fail.
 *
 * Accounts are deliberately separate per group. The password tests leave an
 * account whose password is no longer `PASSWORD`, and the rate limit on
 * `/me/password` is per account, so sharing one would make the suite's results
 * depend on its order.
 */

const accounts = new Accounts();

describe.skipIf(!hasDatabase)('profile', () => {
  afterAll(async () => {
    await accounts.cleanUp();
  });

  // -------------------------------------------------------------------------
  // GET /me
  // -------------------------------------------------------------------------

  describe('GET /me', () => {
    let user: Registered;

    beforeAll(async () => {
      user = await accounts.register('profile-get');
    });

    it('returns the profile the account was created with', async () => {
      const me = await data<UserResponse>(await call('/me', { cookie: user.cookie }));

      expect(me).toMatchObject({
        id: user.id,
        email: user.email,
        defaultCurrency: 'USD',
        language: 'en',
        timezone: 'Asia/Phnom_Penh',
        darkMode: false,
      });
      expect(Date.parse(me.createdAt)).not.toBeNaN();
    });

    it('never carries a password or a hash', async () => {
      const me = await data<Record<string, unknown>>(await call('/me', { cookie: user.cookie }));

      // Asserting on the key set, not on the serialised text: a test that
      // searched the body for "hash" would pass on a field called
      // `passwordHash` holding an empty string.
      expect(Object.keys(me).sort()).toEqual([
        'avatar',
        'createdAt',
        'darkMode',
        'defaultCurrency',
        'email',
        'fullName',
        'id',
        'language',
        'timezone',
      ]);
    });

    it('answers 401 without a session', async () => {
      expect((await call('/me')).status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // PATCH /me
  // -------------------------------------------------------------------------

  describe('PATCH /me', () => {
    let user: Registered;

    beforeAll(async () => {
      user = await accounts.register('profile-patch');
    });

    const patch = (body: unknown): Promise<Response> =>
      call('/me', { method: 'PATCH', cookie: user.cookie, body });

    const readBack = async (): Promise<UserResponse> =>
      data<UserResponse>(await call('/me', { cookie: user.cookie }));

    it('saves every field, and returns the profile as it now stands', async () => {
      const returned = await data<UserResponse>(
        await patch({
          fullName: 'Sok Dara',
          defaultCurrency: 'KHR',
          language: 'km',
          timezone: 'Asia/Bangkok',
          darkMode: true,
        }),
      );

      const expected = {
        fullName: 'Sok Dara',
        defaultCurrency: 'KHR',
        language: 'km',
        timezone: 'Asia/Bangkok',
        darkMode: true,
      };

      expect(returned).toMatchObject(expected);

      // The point of the test: a second request, so this is what was stored
      // rather than what the handler was handed.
      expect(await readBack()).toMatchObject(expected);
    });

    it('leaves out fields alone', async () => {
      await patch({ darkMode: false });
      const me = await readBack();

      // Only darkMode moved; the four set above are untouched.
      expect(me).toMatchObject({
        fullName: 'Sok Dara',
        defaultCurrency: 'KHR',
        language: 'km',
        timezone: 'Asia/Bangkok',
        darkMode: false,
      });
    });

    /**
     * Same rule and same split as a category icon: the file goes to a separate
     * upload service and only its bare filename is stored here. The shared rule
     * lives in `src/lib/uploaded-image.ts`.
     */
    describe('avatar', () => {
      it('is null on a fresh account', async () => {
        const fresh = await accounts.register('profile-avatar-new');
        const me = await data<UserResponse>(await call('/me', { cookie: fresh.cookie }));

        expect(me.avatar).toBeNull();
      });

      it('takes a filename and gives it straight back', async () => {
        const returned = await data<UserResponse>(await patch({ avatar: 'a3f1c0-avatar.png' }));

        expect(returned.avatar).toBe('a3f1c0-avatar.png');
        expect((await readBack()).avatar).toBe('a3f1c0-avatar.png');
      });

      it('takes an .svg filename', async () => {
        const returned = await data<UserResponse>(await patch({ avatar: 'face.svg' }));

        expect(returned.avatar).toBe('face.svg');
      });

      it('drops a cache-busting query string', async () => {
        const returned = await data<UserResponse>(await patch({ avatar: 'me.jpg?v=2' }));

        expect(returned.avatar).toBe('me.jpg');
      });

      it('refuses a URL, including one on the upload service itself', async () => {
        for (const value of [
          'https://uploads.vitou.site/files/salary-tracking/me.png',
          'https://evil.example/x.png',
          'javascript:alert(1)//x.png',
          'data:image/png;base64,AAAA',
        ]) {
          const response = await patch({ avatar: value });
          expect(response.status, value).toBe(422);
        }
      });

      it('refuses anything that is not a plain filename', async () => {
        for (const value of [
          '../../../etc/passwd.png',
          'nested/path/x.png',
          'nested\\path\\x.png',
          'a..b.png',
          '.hidden.png',
          'noextension',
          'x.exe',
          '',
        ]) {
          const response = await patch({ avatar: value });
          expect(response.status, JSON.stringify(value)).toBe(422);
        }
      });

      it('clears it with null, and leaves it alone when left out', async () => {
        await patch({ avatar: 'keep-me.webp' });

        const cleared = await data<UserResponse>(await patch({ avatar: null }));
        expect(cleared.avatar).toBeNull();

        await patch({ avatar: 'third.avif' });
        // A rename must not lose the picture.
        const renamed = await data<UserResponse>(await patch({ fullName: 'Sok Dara' }));
        expect(renamed.avatar).toBe('third.avif');
      });
    });

    it('trims a name, the same way register does', async () => {
      const me = await data<UserResponse>(await patch({ fullName: '  Sok Dara  ' }));
      expect(me.fullName).toBe('Sok Dara');
    });

    it('refuses an empty body', async () => {
      const response = await patch({});
      expect(response.status).toBe(422);

      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('at least one field');
    });

    it('refuses a timezone this runtime does not know', async () => {
      const response = await patch({ timezone: 'Mars/Olympus_Mons' });
      expect(response.status).toBe(422);

      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('IANA');
    });

    it('refuses an unknown field rather than ignoring it', async () => {
      expect((await patch({ darkMode: true, favouriteColour: 'blue' })).status).toBe(422);
    });

    it('refuses to change the email address', async () => {
      // Not in the schema, so it lands as an unknown field. The address is the
      // account's identity and the route a reset takes; moving it needs a
      // confirm-the-new-address flow v1 does not have.
      const response = await patch({ email: 'someone-else@example.com' });
      expect(response.status).toBe(422);

      expect((await readBack()).email).toBe(user.email);
    });

    it('refuses an empty name', async () => {
      expect((await patch({ fullName: '   ' })).status).toBe(422);
    });

    it('needs the CSRF header', async () => {
      const response = await call('/me', {
        method: 'PATCH',
        cookie: user.cookie,
        omitCsrf: true,
        body: { darkMode: true },
      });

      expect(response.status).toBe(403);
    });

    it('needs a session', async () => {
      expect((await call('/me', { method: 'PATCH', body: { darkMode: true } })).status).toBe(401);
    });
  });

  // -------------------------------------------------------------------------
  // The timezone, which is not a cosmetic preference
  // -------------------------------------------------------------------------

  describe('changing the timezone re-buckets the history', () => {
    let user: Registered;
    let expense: ExpenseResponse;

    /**
     * 17:30 UTC on 30 September is 00:30 on 1 October in Phnom Penh (UTC+7) and
     * still 30 September in UTC. One instant, two calendar days -- and two
     * different months.
     */
    const INSTANT = '2026-09-30T17:30:00.000Z';

    beforeAll(async () => {
      user = await accounts.register('profile-tz');

      const categories = await data<CategoryResponse[]>(
        await call('/categories', { cookie: user.cookie }),
      );

      const created = await call('/expenses', {
        method: 'POST',
        cookie: user.cookie,
        body: {
          categoryId: categories[0]!.id,
          name: 'Late taxi',
          currency: 'USD',
          amount: '9.00',
          spentAt: INSTANT,
        },
      });

      if (created.status !== 201) {
        throw new Error(`expense -> ${created.status}: ${await created.text()}`);
      }

      expense = (await created.json<{ data: ExpenseResponse }>()).data;
    });

    const monthCount = async (month: string): Promise<number> => {
      const response = await call(`/expenses?month=${month}`, { cookie: user.cookie });
      const body = await response.json<{ meta: { total: number } }>();
      return body.meta.total;
    };

    const localDate = async (): Promise<string> =>
      (await data<ExpenseResponse>(await call(`/expenses/${expense.id}`, { cookie: user.cookie })))
        .localDate;

    it('reads as 1 October in Phnom Penh', async () => {
      expect(expense.localDate).toBe('2026-10-01');
      expect(await monthCount('2026-10')).toBe(1);
      expect(await monthCount('2026-09')).toBe(0);
    });

    it('reads as 30 September once the timezone moves to UTC', async () => {
      const patched = await call('/me', {
        method: 'PATCH',
        cookie: user.cookie,
        body: { timezone: 'Etc/UTC' },
      });
      expect(patched.status).toBe(200);

      // Not one stored row changed. `localDate` is worked out from the instant
      // and the profile every time it is asked, which is exactly why a timezone
      // change is not cosmetic -- and why the guide tells the UI to confirm it.
      expect(await localDate()).toBe('2026-09-30');

      // And it has moved MONTH, so last month's totals, the budget that month
      // is judged against and whether an alert fired all move with it.
      expect(await monthCount('2026-10')).toBe(0);
      expect(await monthCount('2026-09')).toBe(1);
    });

    it('keeps the instant itself untouched', async () => {
      const again = await data<ExpenseResponse>(
        await call(`/expenses/${expense.id}`, { cookie: user.cookie }),
      );

      // The fact did not move; only the answer to "which day was that" did.
      expect(again.spentAt).toBe(INSTANT);
    });
  });

  // -------------------------------------------------------------------------
  // PUT /me/password
  // -------------------------------------------------------------------------

  describe('PUT /me/password', () => {
    let user: Registered;
    const NEW_PASSWORD = 'a-rather-better-passphrase';

    beforeAll(async () => {
      user = await accounts.register('profile-pw');
    });

    const change = (body: unknown): Promise<Response> =>
      call('/me/password', { method: 'PUT', cookie: user.cookie, body });

    const login = (password: string): Promise<Response> =>
      call('/auth/login', { method: 'POST', body: { email: user.email, password } });

    it('refuses a wrong current password with 401, the same as a failed login', async () => {
      const response = await change({
        currentPassword: 'not-the-current-password',
        newPassword: NEW_PASSWORD,
      });

      expect(response.status).toBe(401);

      // The same code and message as a bad login, so neither reply tells an
      // attacker anything the other does not.
      const body = await response.json<{ error: { code: string } }>();
      expect(body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('refuses a new password identical to the current one', async () => {
      const response = await change({ currentPassword: PASSWORD, newPassword: PASSWORD });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { field: string }[] } }>();
      expect(body.error.details[0]?.field).toBe('newPassword');
    });

    it('refuses a new password that is too short', async () => {
      const response = await change({ currentPassword: PASSWORD, newPassword: 'short' });
      expect(response.status).toBe(422);
    });

    it('refuses a new password containing the email address', async () => {
      const localPart = user.email.split('@')[0]!;
      const response = await change({
        currentPassword: PASSWORD,
        newPassword: `${localPart}-1`,
      });

      expect(response.status).toBe(422);
      const body = await response.json<{ error: { details: { issue: string }[] } }>();
      expect(body.error.details[0]?.issue).toContain('email address');
    });

    it('changes the password, and says so with 204 and no body', async () => {
      const response = await change({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });

      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
    });

    it('means the old password no longer works and the new one does', async () => {
      expect((await login(PASSWORD)).status).toBe(401);
      expect((await login(NEW_PASSWORD)).status).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // What a password change does to sessions
  // -------------------------------------------------------------------------

  describe('a password change and the other sessions', () => {
    let user: Registered;
    let secondCookie: string;

    beforeAll(async () => {
      user = await accounts.register('profile-sessions');

      // A second device: same account, its own session row.
      const second = await call('/auth/login', {
        method: 'POST',
        body: { email: user.email, password: PASSWORD },
      });
      if (second.status !== 200) throw new Error(`second login -> ${second.status}`);

      secondCookie = sessionCookie(second).header;
    });

    it('starts with both sessions working', async () => {
      expect((await call('/me', { cookie: user.cookie })).status).toBe(200);
      expect((await call('/me', { cookie: secondCookie })).status).toBe(200);
    });

    it('signs out the other session but keeps the one that asked', async () => {
      const changed = await call('/me/password', {
        method: 'PUT',
        cookie: user.cookie,
        body: { currentPassword: PASSWORD, newPassword: 'yet-another-good-passphrase' },
      });
      expect(changed.status).toBe(204);

      // The stolen-cookie case: the whole point of changing a password is that
      // whoever else had the old one loses their way in. If this session
      // survived, the change would have secured nothing.
      expect((await call('/me', { cookie: secondCookie })).status).toBe(401);

      // ...and the user is not signed out of the app they just used, which is
      // what would teach people never to change their password.
      expect((await call('/me', { cookie: user.cookie })).status).toBe(200);
    });
  });
});
