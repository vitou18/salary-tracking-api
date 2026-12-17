import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { ValidationError } from '../lib/errors';
import { zodToDetails } from './error-handler';

/**
 * PLAN 11: validate every input at the API edge, and write the Zod schema
 * first -- the same schemas become the OpenAPI spec, so the docs cannot drift.
 *
 * The parsed value replaces the raw one, so controllers only ever see data
 * that has been checked and coerced.
 */
export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

/** `req.valid.body` / `.query` / `.params`, typed per route. */
export interface ValidatedRequest<S extends ValidationSchemas> extends Request {
  valid: {
    body: S['body'] extends ZodTypeAny ? z.infer<S['body']> : undefined;
    query: S['query'] extends ZodTypeAny ? z.infer<S['query']> : undefined;
    params: S['params'] extends ZodTypeAny ? z.infer<S['params']> : undefined;
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      valid: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };
    }
  }
}

export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      req.valid = {
        body: parsePart(schemas.body, req.body, 'body'),
        // Express 5 makes req.query a getter, so the parsed copy lives on
        // req.valid rather than replacing it.
        query: parsePart(schemas.query, req.query, 'query'),
        params: parsePart(schemas.params, req.params, 'params'),
      };
      next();
    } catch (error) {
      // Already a `ValidationError` if it came from Zod; `parsePart` converted
      // it there, where the part's name was still known.
      next(error);
    }
  };
}

/**
 * Parses one part and turns its failure into a 422 straight away, rather than
 * letting one `try` cover all three. The part's name is needed for an issue
 * with no path -- see `zodToDetails` -- and a single catch could no longer tell
 * which of the three had thrown.
 */
function parsePart(schema: ZodTypeAny | undefined, value: unknown, part: string): unknown {
  if (!schema) return undefined;

  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) throw new ValidationError(zodToDetails(error, part));
    throw error;
  }
}

/**
 * Wraps an async controller so a rejected promise reaches the error handler.
 * Express 4 does not do this by itself.
 */
export function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}
