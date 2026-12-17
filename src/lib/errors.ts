/**
 * Every error the API returns on purpose. The shape matches PLAN section 7:
 *
 *   { "error": { "code": "VALIDATION_ERROR", "message": "...",
 *                "details": [{ "field": "amount", "issue": "..." }] } }
 */

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'BAD_REQUEST'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'SESSION_EXPIRED'
  | 'FORBIDDEN'
  | 'CSRF_FAILED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'SERVICE_UNAVAILABLE';

export interface ErrorDetail {
  field: string;
  issue: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: ErrorDetail[];

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    /** `cause` is kept out of the response body and only ever logged. */
    options: { details?: ErrorDetail[]; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (options.details) this.details = options.details;
  }
}

/** 400 -- the request itself is malformed (bad JSON, wrong content type). */
export class BadRequestError extends ApiError {
  constructor(message = 'The request could not be understood.', details?: ErrorDetail[]) {
    super(400, 'BAD_REQUEST', message, details ? { details } : {});
  }
}

/** 422 -- the request parsed, but a value is not acceptable. */
export class ValidationError extends ApiError {
  constructor(details: ErrorDetail[], message = 'One or more values are not valid.') {
    super(422, 'VALIDATION_ERROR', message, { details });
  }
}

/** 401 -- no usable session. The UI sends the user to Log in. */
export class UnauthenticatedError extends ApiError {
  constructor(
    message = 'You are not signed in.',
    code: Extract<
      ErrorCode,
      'UNAUTHENTICATED' | 'INVALID_CREDENTIALS' | 'SESSION_EXPIRED'
    > = 'UNAUTHENTICATED',
  ) {
    super(401, code, message);
  }
}

/** 403 -- signed in, but this request is not allowed (e.g. the CSRF check). */
export class ForbiddenError extends ApiError {
  constructor(message = 'This request is not allowed.', code: ErrorCode = 'FORBIDDEN') {
    super(403, code, message);
  }
}

export class NotFoundError extends ApiError {
  constructor(what = 'resource') {
    super(404, 'NOT_FOUND', `That ${what} does not exist.`);
  }
}

/** 409 -- conflicts with something that already exists. */
export class ConflictError extends ApiError {
  constructor(message: string, details?: ErrorDetail[]) {
    super(409, 'CONFLICT', message, details ? { details } : {});
  }
}

export class RateLimitedError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds = 60, message = 'Too many requests. Please try again shortly.') {
    super(429, 'RATE_LIMITED', message);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class InternalError extends ApiError {
  constructor(message = 'Something went wrong on our side.', cause?: unknown) {
    super(500, 'INTERNAL_ERROR', message, cause !== undefined ? { cause } : {});
  }
}

/** 503 -- a dependency (the database, the mail server) is unreachable. */
export class ServiceUnavailableError extends ApiError {
  constructor(message = 'A dependency is unavailable. Please try again shortly.', cause?: unknown) {
    super(503, 'SERVICE_UNAVAILABLE', message, cause !== undefined ? { cause } : {});
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Safe one-line description of any thrown value, for logs. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
