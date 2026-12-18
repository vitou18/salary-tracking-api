import { describe, expect, it } from 'vitest';
import {
  createToken,
  hashPassword,
  needsRehash,
  parseHash,
  sha256Hex,
  verifyPassword,
  type PasswordPolicy,
} from '../src/lib/password';

// Low on purpose: these assert behaviour, not cost.
const ITERATIONS = 10_000;

const PEPPER = 'test-pepper-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OLD_PEPPER = 'test-pepper-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const peppered: PasswordPolicy = { iterations: ITERATIONS, pepper: PEPPER };
const unpeppered: PasswordPolicy = { iterations: ITERATIONS };

describe('hashPassword', () => {
  it('produces a self-describing hash carrying its iteration count and pepper', async () => {
    const stored = await hashPassword('correct horse battery staple', peppered);
    const parsed = parseHash(stored);

    expect(stored.startsWith(`pbkdf2$sha256$${ITERATIONS}$`)).toBe(true);
    expect(parsed?.iterations).toBe(ITERATIONS);
    // Eight hex characters identify which pepper made it, so one can be
    // rotated without an id to keep in step by hand.
    expect(parsed?.pepperId).toMatch(/^[0-9a-f]{8}$/);
  });

  it('records when no pepper was used', async () => {
    const stored = await hashPassword('password', unpeppered);
    expect(parseHash(stored)?.pepperId).toBe('none');
  });

  it('salts every hash, so one password never stores the same string twice', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same password', peppered),
      hashPassword('same password', peppered),
    ]);

    expect(a).not.toBe(b);
    await expect(verifyPassword('same password', a, peppered)).resolves.toBe(true);
    await expect(verifyPassword('same password', b, peppered)).resolves.toBe(true);
  });

  it('never stores the password or the pepper', async () => {
    const stored = await hashPassword('hunter2', peppered);

    expect(stored).not.toContain('hunter2');
    expect(stored).not.toContain(PEPPER);
  });
});

describe('parseHash', () => {
  it('refuses a stored hash that asks for more iterations than we ever write', async () => {
    const stored = await hashPassword('correct horse battery staple', { iterations: 10_000 });
    const absurd = stored.replace(/^pbkdf2[$]sha256[$]10000[$]/, 'pbkdf2$sha256$900000000$');

    // Rejected while parsing, so deriveBits is never reached: a row written
    // by something other than this API costs one failed sign-in, not the
    // request's whole CPU budget.
    expect(parseHash(absurd)).toBeNull();
    await expect(
      verifyPassword('correct horse battery staple', absurd, { iterations: 10_000 }),
    ).resolves.toBe(false);
  });

  it('still accepts a count at the ceiling', async () => {
    const stored = await hashPassword('correct horse battery staple', { iterations: 10_000 });
    const atLimit = stored.replace(/^pbkdf2[$]sha256[$]10000[$]/, 'pbkdf2$sha256$1000000$');

    expect(parseHash(atLimit)?.iterations).toBe(1_000_000);
  });
});

describe('verifyPassword', () => {
  it('accepts the right password and rejects a wrong one', async () => {
    const stored = await hashPassword('s3cret-passphrase', peppered);

    await expect(verifyPassword('s3cret-passphrase', stored, peppered)).resolves.toBe(true);
    await expect(verifyPassword('s3cret-passphras', stored, peppered)).resolves.toBe(false);
    await expect(verifyPassword('S3cret-passphrase', stored, peppered)).resolves.toBe(false);
    await expect(verifyPassword('', stored, peppered)).resolves.toBe(false);
  });

  it('treats equivalent Unicode spellings as the same password', async () => {
    // U+00E9 against e + U+0301: the same text typed two ways. NFKC folds them,
    // so a password set on one keyboard still works on another.
    const stored = await hashPassword('café-password', peppered);
    await expect(verifyPassword('café-password', stored, peppered)).resolves.toBe(true);
  });

  it('returns false rather than throwing on a malformed stored value', async () => {
    const broken = [
      '',
      'not-a-hash',
      // The old five-part format, before the pepper id.
      'pbkdf2$sha256$10000$c2FsdA$aGFzaA',
      'pbkdf2$sha256$abc$none$x$y',
      'pbkdf2$sha512$1$none$x$y',
      'pbkdf2$sha256$1$NOTHEX!!$x$y',
    ];

    for (const value of broken) {
      await expect(verifyPassword('anything', value, peppered)).resolves.toBe(false);
    }
  });

  it('cannot verify a hash whose pepper is gone -- a stolen database is useless', async () => {
    const stored = await hashPassword('s3cret-passphrase', peppered);

    // Everything the attacker has: the row, and the right password. Without the
    // pepper, which lives only in Worker secrets, it still does not open.
    await expect(verifyPassword('s3cret-passphrase', stored, unpeppered)).resolves.toBe(false);
    await expect(
      verifyPassword('s3cret-passphrase', stored, { iterations: ITERATIONS, pepper: OLD_PEPPER }),
    ).resolves.toBe(false);
  });

  it('still verifies hashes made with the previous pepper during a rotation', async () => {
    const stored = await hashPassword('s3cret-passphrase', {
      iterations: ITERATIONS,
      pepper: OLD_PEPPER,
    });

    const rotating: PasswordPolicy = {
      iterations: ITERATIONS,
      pepper: PEPPER,
      previousPepper: OLD_PEPPER,
    };

    await expect(verifyPassword('s3cret-passphrase', stored, rotating)).resolves.toBe(true);
    await expect(verifyPassword('wrong', stored, rotating)).resolves.toBe(false);
  });
});

describe('needsRehash', () => {
  it('asks for a rehash when the iteration count is behind', async () => {
    const stored = await hashPassword('password', peppered);

    await expect(needsRehash(stored, peppered)).resolves.toBe(false);
    await expect(needsRehash(stored, { iterations: ITERATIONS - 1, pepper: PEPPER })).resolves.toBe(
      false,
    );
    await expect(needsRehash(stored, { iterations: ITERATIONS + 1, pepper: PEPPER })).resolves.toBe(
      true,
    );
  });

  it('asks for a rehash when the pepper has changed or appeared', async () => {
    const withOld = await hashPassword('password', { iterations: ITERATIONS, pepper: OLD_PEPPER });
    const withNone = await hashPassword('password', unpeppered);

    await expect(
      needsRehash(withOld, { iterations: ITERATIONS, pepper: PEPPER, previousPepper: OLD_PEPPER }),
    ).resolves.toBe(true);
    await expect(needsRehash(withNone, peppered)).resolves.toBe(true);
  });

  it('asks for a rehash for anything it cannot parse', async () => {
    await expect(needsRehash('garbage', peppered)).resolves.toBe(true);
  });
});

describe('tokens', () => {
  it('creates distinct 256-bit url-safe tokens', () => {
    const tokens = new Set(Array.from({ length: 50 }, () => createToken()));

    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
  });

  it('hashes a token to stable hex, so only the hash need ever be stored', async () => {
    const token = createToken();
    const other = createToken();

    await expect(sha256Hex(token)).resolves.toMatch(/^[0-9a-f]{64}$/);
    await expect(sha256Hex(token)).resolves.toBe(await sha256Hex(token));
    await expect(sha256Hex(token)).resolves.not.toBe(await sha256Hex(other));
  });
});
