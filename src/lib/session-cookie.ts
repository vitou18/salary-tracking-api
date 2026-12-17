import type { Response } from 'express';
import { SESSION_COOKIE_NAME, SESSION_TTL_DAYS } from '../config/constants';

/**
 * The one session cookie: `st_session`, `HttpOnly; Secure; SameSite=Strict`
 * (PLAN section 4). JavaScript in the browser can never read it, and no token
 * is ever returned in a response body.
 *
 * **Why the cookie is signed.** The value is `<token>.<signature>`, where the
 * signature is an HMAC-SHA256 of the token under `SESSION_COOKIE_SECRET`,
 * truncated to 16 bytes. The token alone would be safe -- it is 256 bits of
 * randomness and only its SHA-256 is stored -- so the signature is not there to
 * protect the session. It is there so a cookie this API did not issue can be
 * rejected on CPU alone, without a round trip to Postgres. Crawlers, stale
 * cookies from another app on the same host and outright guesses then cost
 * nothing but a hash.
 *
 * `SameSite=Strict` works in local development because a UI on
 * `localhost:5173` and this API on `localhost:8787` are the same site (ports do
 * not count), and `Secure` works there too because browsers treat `localhost`
 * as a secure context.
 */

const SIGNATURE_BYTES = 16;

/** `<token>.<signature>`; the token itself never contains a dot. */
const COOKIE_VALUE = /^([A-Za-z0-9_-]{16,128})\.([A-Za-z0-9_-]{10,64})$/;

export interface SessionCookieOptions {
  secret: string;
}

export async function signSessionToken(token: string, secret: string): Promise<string> {
  return `${token}.${await sign(token, secret)}`;
}

/**
 * The token inside a cookie value, or `null` when the value is malformed or
 * the signature does not match. Never throws: a bad cookie is an ordinary
 * event, not an error.
 */
export async function readSessionToken(
  value: string | undefined,
  secret: string,
): Promise<string | null> {
  if (!value) return null;

  const match = COOKIE_VALUE.exec(value);
  if (!match) return null;

  const [, token, signature] = match as unknown as [string, string, string];

  // Both sides are derived from the same secret, so comparing them in constant
  // time keeps the signature itself from being discovered one byte at a time.
  if (!constantTimeEqual(signature, await sign(token, secret))) return null;

  return token;
}

export function setSessionCookie(res: Response, value: string, expiresAt: Date): void {
  res.cookie(SESSION_COOKIE_NAME, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: Response): void {
  // The attributes have to match the ones the cookie was set with, or the
  // browser keeps the original.
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
  });
}

/** When a session created now should expire. Sliding: extended on use. */
export function sessionExpiry(from: Date = new Date()): Date {
  return new Date(from.getTime() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
}

async function sign(token: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token)),
  );

  return toBase64Url(signature.subarray(0, SIGNATURE_BYTES));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
