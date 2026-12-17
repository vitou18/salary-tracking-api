/**
 * Password hashing with PBKDF2-SHA256 over WebCrypto, which is built into
 * Workers -- no package, no native add-on (PLAN section 3).
 *
 * Stored format, one self-describing string:
 *
 *   pbkdf2$sha256$<iterations>$<salt base64url>$<hash base64url>
 *
 * The iteration count travels with the hash, so it can be raised later without
 * locking anybody out: an old hash still verifies at its own count, and
 * `needsRehash` says when to replace it on the next successful sign-in
 * (PLAN section 6).
 */

const ALGORITHM = 'PBKDF2';
const DIGEST = 'SHA-256';
const SALT_BYTES = 16;
const KEY_BITS = 256;
const PREFIX = 'pbkdf2';

export interface ParsedHash {
  iterations: number;
  salt: Uint8Array;
  hash: Uint8Array;
}

export async function hashPassword(password: string, iterations: number): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(password, salt, iterations);
  return [PREFIX, 'sha256', iterations, toBase64Url(salt), toBase64Url(hash)].join('$');
}

/**
 * Constant-time comparison, so a wrong password cannot be narrowed down by
 * timing. Returns false rather than throwing on a malformed stored value.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;

  const candidate = await derive(password, parsed.salt, parsed.iterations);
  return timingSafeEqual(candidate, parsed.hash);
}

/** True when the stored hash is weaker than the count now configured. */
export function needsRehash(stored: string, iterations: number): boolean {
  const parsed = parseHash(stored);
  return parsed === null || parsed.iterations < iterations;
}

export function parseHash(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 5) return null;

  const [prefix, digest, iterationsText, saltText, hashText] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (prefix !== PREFIX || digest !== 'sha256') return null;

  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations < 1) return null;

  try {
    return { iterations, salt: fromBase64Url(saltText), hash: fromBase64Url(hashText) };
  } catch {
    return null;
  }
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFKC')),
    ALGORITHM,
    false,
    ['deriveBits'],
  );

  const bits = await crypto.subtle.deriveBits(
    { name: ALGORITHM, hash: DIGEST, salt: salt as BufferSource, iterations },
    key,
    KEY_BITS,
  );

  return new Uint8Array(bits);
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
 * leaked database row cannot be replayed as a cookie (PLAN section 6).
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
