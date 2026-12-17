/**
 * Stand-in for `iconv-lite`, aliased in `wrangler.toml`.
 *
 * Why: importing Express 4 reads `bodyParser.json`, which eagerly loads
 * `raw-body` -> `iconv-lite`. Under the Workers CJS interop `iconv-lite` fails
 * with `require_streams(...) is not a function` and the Worker never starts --
 * the "an Express middleware fails on Workers" risk in PLAN section 12.
 *
 * The API never uses body-parser (see `src/middleware/body.ts`), so nothing
 * here is on a live path. It still implements the small surface body-parser
 * touches, on top of the platform's own TextDecoder, so the failure mode is a
 * clear error rather than a missing function.
 *
 * Only the encodings a JSON API can legitimately receive are supported;
 * anything else throws, exactly as `iconv-lite` would for an unknown encoding.
 */

const SUPPORTED = new Set([
  'utf8',
  'utf-8',
  'utf8mb4',
  'ascii',
  'us-ascii',
  'latin1',
  'iso-8859-1',
  'binary',
]);

function normalise(encoding: string): string {
  return encoding.toLowerCase().replace(/[^0-9a-z]/g, '');
}

function toDecoderLabel(encoding: string): string {
  const key = normalise(encoding);
  if (key === 'latin1' || key === 'iso88591' || key === 'binary') return 'iso-8859-1';
  if (key === 'ascii' || key === 'usascii') return 'ascii';
  return 'utf-8';
}

export function encodingExists(encoding: string): boolean {
  return SUPPORTED.has(normalise(encoding).replace(/^utf8$/, 'utf8'))
    ? true
    : SUPPORTED.has(encoding.toLowerCase());
}

export function decode(buffer: Uint8Array, encoding: string): string {
  if (!encodingExists(encoding)) {
    throw new Error(`Encoding not recognized: '${encoding}' (iconv-lite is stubbed on Workers)`);
  }
  return new TextDecoder(toDecoderLabel(encoding)).decode(buffer);
}

export function encode(content: string, encoding: string): Uint8Array {
  if (normalise(encoding) !== 'utf8') {
    throw new Error(
      `Encoding not supported for encode: '${encoding}' (iconv-lite is stubbed on Workers)`,
    );
  }
  return new TextEncoder().encode(content);
}

/** `raw-body` checks this before using the stream API, which we do not provide. */
export const supportsStreams = false;

export function getCodec(encoding: string): { encoder: unknown; decoder: unknown } {
  if (!encodingExists(encoding)) {
    throw new Error(`Encoding not recognized: '${encoding}' (iconv-lite is stubbed on Workers)`);
  }
  return { encoder: null, decoder: null };
}

export default { encodingExists, decode, encode, getCodec, supportsStreams };
