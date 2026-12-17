import type { ErrorRequestHandler, NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import {
  ApiError,
  NotFoundError,
  RateLimitedError,
  describeError,
  isApiError,
  type ErrorDetail,
} from '../lib/errors';
import { rootLogger } from '../lib/logger';

/**
 * Turns a Zod failure into the `details` array from PLAN section 7.
 *
 * `part` names where the value came from, and is only used for an issue with no
 * path -- one about the object as a whole, such as "give at least one field to
 * change" or an unrecognised key. Without it those read `(body)` even when the
 * offending key was in the query string, which sends a reader looking in the
 * wrong place. `validate()` knows which part it was parsing and says so.
 */
export function zodToDetails(error: ZodError, part = 'body'): ErrorDetail[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : `(${part})`,
    issue: issue.message,
  }));
}

/** 404 for any path no route matched. Mounted after every route. */
export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new NotFoundError('endpoint'));
};

/**
 * The single error handler. Every route either sends a response or throws;
 * nothing else writes an error body.
 */
export const errorHandler: ErrorRequestHandler = (
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  // Express cannot change headers once the response has started.
  if (res.headersSent) {
    next(error);
    return;
  }

  const log = req.ctx?.log ?? rootLogger;
  const apiError = toApiError(error);

  if (apiError.status >= 500) {
    log.error('unhandled error', {
      code: apiError.code,
      status: apiError.status,
      error: describeError(apiError.cause ?? error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  } else {
    log.warn('request rejected', { code: apiError.code, status: apiError.status });
  }

  if (apiError instanceof RateLimitedError) {
    res.setHeader('Retry-After', String(apiError.retryAfterSeconds));
  }

  res.status(apiError.status).json({
    error: {
      code: apiError.code,
      message: apiError.message,
      ...(apiError.details ? { details: apiError.details } : {}),
    },
  });
};

function toApiError(error: unknown): ApiError {
  if (isApiError(error)) return error;

  if (error instanceof ZodError) {
    return new ApiError(422, 'VALIDATION_ERROR', 'One or more values are not valid.', {
      details: zodToDetails(error),
    });
  }

  // express.json() rejects bad JSON and oversized bodies with these.
  if (isHttpError(error)) {
    if (error.type === 'entity.too.large') {
      return new ApiError(413, 'BAD_REQUEST', 'The request body is too large.');
    }
    if (error.status === 400) {
      return new ApiError(400, 'BAD_REQUEST', 'The request body is not valid JSON.');
    }
  }

  // Anything else is a bug. Never show its message to the caller.
  return new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong on our side.', {
    cause: error,
  });
}

interface HttpError {
  status: number;
  type?: string;
}

function isHttpError(error: unknown): error is HttpError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as HttpError).status === 'number'
  );
}
