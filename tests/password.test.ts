import { describe, expect, it } from 'vitest';
import {
  createToken,
  hashPassword,
  needsRehash,
  parseHash,
  sha256Hex,
  verifyPassword,
} from '../src/lib/password';

// Low on purpose: these assert behaviour, not cost.
const ITERATIONS = 10_000;

describe('hashPassword', () => {
  it('produces a self-describing hash that carries its iteration count', async () => {
    const stored = await hashPassword('correct horse battery staple', ITERATIONS);

    expect(stored.startsWith(`pbkdf2$sha256$${ITERATIONS}$`)).toBe(true);
    expect(parseHash(stored)?.iterations).toBe(ITERATIONS);
  });

  it('salts every hash, so one password never stores the same string twice', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same password', ITERATIONS),
      hashPassword('same password', ITERATIONS),
    ]);

    expect(a).not.toBe(b);
    await expect(verifyPassword('same password', a)).resolves.toBe(true);
    await expect(verifyPassword('same password', b)).resolves.toBe(true);
  });

  it('never stores the password itself', async () => {
    const stored = await hashPassword('hunter2', ITERATIONS);
    expect(stored).not.toContain('hunter2');
  });
});

describe('verifyPassword', () => {
  it('accepts the right password and rejects a wrong one', async () => {
    const stored = await hashPassword('s3cret-passphrase', ITERATIONS);

    await expect(verifyPassword('s3cret-passphrase', stored)).resolves.toBe(true);
    await expect(verifyPassword('s3cret-passphras', stored)).resolves.toBe(false);
    await expect(verifyPassword('S3cret-passphrase', stored)).resolves.toBe(false);
    await expect(verifyPassword('', stored)).resolves.toBe(false);
  });

  it('treats equivalent Unicode spellings as the same password', async () => {
    // U+00E9 against e + U+0301: the same text typed two ways. NFKC folds them,
    // so a password set on one keyboard still works on another.
    const stored = await hashPassword('café-password', ITERATIONS);
    await expect(verifyPassword('café-password', stored)).resolves.toBe(true);
  });

  it('returns false rather than throwing on a malformed stored value', async () => {
    for (const broken of ['', 'not-a-hash', 'pbkdf2$sha256$abc$x$y', 'pbkdf2$sha512$1$x$y']) {
      await expect(verifyPassword('anything', broken)).resolves.toBe(false);
    }
  });
});

describe('needsRehash', () => {
  it('asks for a rehash only when the stored count is behind', async () => {
    const stored = await hashPassword('password', ITERATIONS);

    expect(needsRehash(stored, ITERATIONS)).toBe(false);
    expect(needsRehash(stored, ITERATIONS - 1)).toBe(false);
    expect(needsRehash(stored, ITERATIONS + 1)).toBe(true);
    expect(needsRehash('garbage', ITERATIONS)).toBe(true);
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
