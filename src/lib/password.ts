/**
 * Password hashing: PBKDF2-SHA256 over WebCrypto, which is built into Workers
 * -- no package, no native add-on (PLAN section 3) -- with a secret pepper
 * applied first.
 *
 * Stored format, one self-describing string:
 *
 *   pbkdf2$sha256$<iterations>$<pepper id>$<salt base64url>$<hash base64url>
 *
 * **Why a pepper.** PBKDF2 costs about 3.3 ms of CPU per 10,000 iterations on
 * this runtime, and the Workers free plan allows 10 ms per request, so no
 * iteration count is both secure and affordable there
 * (docs/setup/runtime-measurements.md). The pepper is what makes a low count
 * tolerable: it is HMAC'd into the password from a secret held only in Worker
 * secrets, never in Postgres, so a stolen database cannot be attacked offline
 * at all -- not slowly, not quickly. It does not make few iterations good; it
 * removes the worst consequence of them.
 *
 * **Rotation.** The pepper id is the first 8 hex characters of SHA-256 of the
 * pepper itself, so a hash records which pepper made it without anyone having
 * to keep an id in step by hand. Set `PASSWORD_PEPPER_PREVIOUS` to the old
 * value when rotating: existing hashes keep verifying against it, and
 * `needsRehash` asks for each to be rebuilt on its owner's next sign-in.
 *
 * The iteration count travels with the hash too, so it can be raised later
 * without locking anybody out.
 */

const ALGORITHM = 'PBKDF2';
const DIGEST = 'SHA-256';
const SALT_BYTES = 16;
const KEY_BITS = 256;
const PREFIX = 'pbkdf2';

/** Recorded when no pepper is configured, which is only ever development. */
const NO_PEPPER_ID = 'none';

/**
 * The most iterations a stored hash may ask for. Matches the ceiling
 * `config/env.ts` puts on PBKDF2_ITERATIONS, so no hash this API writes can
 * exceed it.
 */
const MAX_ITERATIONS = 1_000_000;

/** How a password is turned into a hash right now. */
export interface PasswordPolicy {
  iterations: number;
  /** Current pepper. Required outside development; see config/env.ts. */
  pepper?: string | undefined;
  /** The pepper being rotated out, so old hashes still verify. */
  previousPepper?: string | undefined;
}

export interface ParsedHash {
  iterations: number;
  pepperId: string;
  salt: Uint8Array;
  hash: Uint8Array;
}

export async function hashPassword(password: string, policy: PasswordPolicy): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const pepperId = await pepperIdOf(policy.pepper);
  const hash = await derive(password, policy.pepper, salt, policy.iterations);

  return [PREFIX, 'sha256', policy.iterations, pepperId, toBase64Url(salt), toBase64Url(hash)].join(
    '$',
  );
}

/**
 * Constant-time comparison, so a wrong password cannot be narrowed down by
 * timing. Returns false rather than throwing on a malformed stored value, or on
 * one made with a pepper that is no longer configured.
 */
export async function verifyPassword(
  password: string,
  stored: string,
  policy: PasswordPolicy,
): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;

  const pepper = await pepperFor(parsed.pepperId, policy);
  // `undefined` means "no pepper matched this id": the hash was made with a
  // secret we no longer hold, so it cannot be verified at all.
  if (pepper === undefined) return false;

  const candidate = await derive(password, pepper.value, parsed.salt, parsed.iterations);
  return timingSafeEqual(candidate, parsed.hash);
}

/**
 * True when the stored hash should be rebuilt on the next successful sign-in:
 * the iteration count has been raised, or it was made with an older pepper (or
 * none at all).
 */
export async function needsRehash(stored: string, policy: PasswordPolicy): Promise<boolean> {
  const parsed = parseHash(stored);
  if (parsed === null) return true;
  if (parsed.iterations < policy.iterations) return true;

  return parsed.pepperId !== (await pepperIdOf(policy.pepper));
}

export function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6) return null;

  const [prefix, digest, iterationsText, pepperId, saltText, hashText] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (prefix !== PREFIX || digest !== 'sha256') return null;
  if (!/^(none|[0-9a-f]{8})$/.test(pepperId)) return null;

  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations < 1) return null;
  // The count comes out of the stored string, and verifying is what spends it.
  // Every hash this API writes is bounded by PBKDF2_ITERATIONS, which
  // config/env.ts caps at the same ceiling -- so this only matters if a row is
  // ever written by something else. Then one sign-in attempt would otherwise
  // burn arbitrary CPU, and on Workers that is the whole request budget.
  if (iterations > MAX_ITERATIONS) return null;

  try {
    return { iterations, pepperId, salt: fromBase64Url(saltText), hash: fromBase64Url(hashText) };
  } catch {
    return null;
  }
}

/**
 * HMAC the password with the pepper, then stretch the result with PBKDF2.
 *
 * Peppering first means PBKDF2 always sees a fixed-length 32-byte input, and
 * that an attacker holding only the database has nothing to attack: without the
 * pepper every candidate password produces the wrong HMAC, so no amount of
 * guessing helps. PBKDF2 has no input-length limit of its own, so pre-hashing
 * costs nothing here.
 */
async function derive(
  password: string,
  pepper: string | undefined,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const normalised = new TextEncoder().encode(password.normalize('NFKC'));
  const material = pepper === undefined ? normalised : await hmac(pepper, normalised);

  const key = await crypto.subtle.importKey('raw', material, ALGORITHM, false, ['deriveBits']);

  const bits = await crypto.subtle.deriveBits(
    { name: ALGORITHM, hash: DIGEST, salt: salt as BufferSource, iterations },
    key,
    KEY_BITS,
  );

  return new Uint8Array(bits);
}

async function hmac(secret: string, message: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: DIGEST },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
}

/**
 * Which pepper made a hash with this id. `null` is "no pepper was used",
 * `undefined` is "no configured pepper matches", which is unverifiable.
 */
async function pepperFor(
  pepperId: string,
  policy: PasswordPolicy,
): Promise<{ value: string | undefined } | undefined> {
  if (pepperId === NO_PEPPER_ID) {
    return { value: undefined };
  }

  for (const candidate of [policy.pepper, policy.previousPepper]) {
    if (candidate === undefined) continue;
    if ((await pepperIdOf(candidate)) === pepperId) {
      return { value: candidate };
    }
  }

  return undefined;
}

// Peppers do not change within an isolate, and hashing one on every sign-in
// would be pointless work.
const pepperIds = new Map<string, string>();

async function pepperIdOf(pepper: string | undefined): Promise<string> {
  if (pepper === undefined) return NO_PEPPER_ID;

  const cached = pepperIds.get(pepper);
  if (cached) return cached;

  const id = (await sha256Hex(`pepper-id:${pepper}`)).slice(0, 8);
  pepperIds.set(pepper, id);
  return id;
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

/**
 * SHA-256, hex. Session and reset tokens are only ever stored as this, so a
 * leaked database row cannot be replayed as a cookie (PLAN section 6). These
 * are 256-bit random values, not passwords, so there is nothing to stretch:
 * they cannot be guessed and a slow hash would only cost CPU on every request.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A 256-bit random token, base64url, for cookies and reset links. */
export function createToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
