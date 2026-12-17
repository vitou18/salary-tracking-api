/**
 * Structured JSON logs, read in Workers Logs. One line per event, always with
 * the request id so a request can be followed end to end.
 *
 * Never log a password, a session token, a reset token or a full email address.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** A logger that repeats these fields on every line. */
  child(fields: LogFields): Logger;
}

function write(
  minimum: LogLevel,
  base: LogFields,
  level: LogLevel,
  message: string,
  fields?: LogFields,
): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minimum]) return;

  const line = {
    level,
    time: new Date().toISOString(),
    message,
    ...base,
    ...fields,
  };

  // Workers Logs captures stdout/stderr; one JSON object per line.
  const serialised = JSON.stringify(line);
  if (level === 'error') {
    console.error(serialised);
  } else if (level === 'warn') {
    console.warn(serialised);
  } else {
    console.log(serialised);
  }
}

export function createLogger(minimum: LogLevel = 'info', base: LogFields = {}): Logger {
  return {
    debug: (message, fields) => write(minimum, base, 'debug', message, fields),
    info: (message, fields) => write(minimum, base, 'info', message, fields),
    warn: (message, fields) => write(minimum, base, 'warn', message, fields),
    error: (message, fields) => write(minimum, base, 'error', message, fields),
    child: (fields) => createLogger(minimum, { ...base, ...fields }),
  };
}

/** Used before the env has been read, and by scripts. */
export const rootLogger = createLogger('info');

/**
 * `user@example.com` -> `u***@example.com`. Enough to match a report to a
 * record without writing the address into the logs.
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  const first = email.slice(0, 1);
  const domain = email.slice(at);
  return `${first}***${domain}`;
}
