import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError, BadRequestError } from '../lib/errors';

/**
 * JSON body parser.
 *
 * Express 4's `express.json()` is body-parser, which pulls in `raw-body` and
 * `iconv-lite`; `iconv-lite` breaks under the Workers CJS interop
 * (`require_streams(...) is not a function`) and the Worker will not even
 * start. This is the risk PLAN section 12 lists as "an Express middleware
 * fails on Workers", and the narrow fix is cheaper than swapping the router.
 *
 * The API only ever accepts UTF-8 JSON, so none of what body-parser adds --
 * charset conversion, urlencoded forms, gzip inflation -- is needed.
 */
export function jsonBody(options: { limit: number }): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!mayHaveBody(req)) {
      req.body = {};
      next();
      return;
    }

    const contentType = req.header('content-type') ?? '';
    const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';

    if (mediaType !== '' && mediaType !== 'application/json') {
      next(new ApiError(415, 'BAD_REQUEST', 'The request body must be application/json.'));
      return;
    }

    readBody(req, options.limit).then(
      (raw) => {
        if (raw.length === 0) {
          req.body = {};
          next();
          return;
        }

        try {
          req.body = JSON.parse(raw) as unknown;
        } catch {
          next(new BadRequestError('The request body is not valid JSON.'));
          return;
        }

        next();
      },
      (error: unknown) => next(error),
    );
  };
}

/** A body is only expected on methods that carry one. */
function mayHaveBody(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return false;
  const length = req.header('content-length');
  if (length === '0') return false;
  return length !== undefined || req.header('transfer-encoding') !== undefined;
}

function readBody(req: Request, limit: number): Promise<string> {
  const declared = Number(req.header('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    return Promise.reject(new ApiError(413, 'BAD_REQUEST', 'The request body is too large.'));
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const fail = (error: ApiError): void => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      // Stop reading; the connection is about to be answered with an error.
      req.pause();
      reject(error);
    };

    function onData(chunk: Buffer): void {
      size += chunk.length;
      if (size > limit) {
        fail(new ApiError(413, 'BAD_REQUEST', 'The request body is too large.'));
        return;
      }
      chunks.push(chunk);
    }

    function onEnd(): void {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    }

    function onError(): void {
      fail(new BadRequestError('The request body could not be read.'));
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}
