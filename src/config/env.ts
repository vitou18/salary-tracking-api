import { z } from 'zod';

/**
 * Shape of the bindings Cloudflare hands the Worker.
 *
 * `Hyperdrive` and `RateLimit` are runtime types from `worker-configuration.d.ts`,
 * which `wrangler types` regenerates from `wrangler.toml` (run `pnpm types`).
 * Everything else arrives as a plain string from `[vars]` or
 * `wrangler secret put`, so every one of them is validated below.
 */
export interface Bindings {
  /** Hyperdrive binding in front of Supabase Postgres. */
  HYPERDRIVE: Hyperdrive;

  /** Workers Rate Limiting bindings. Optional so tests can leave them out. */
  RATE_LIMITER?: RateLimit;
  AUTH_RATE_LIMITER?: RateLimit;

  // [vars]
  ENVIRONMENT: string;
  APP_ORIGIN: string;
  APP_BASE_URL: string;
  LOG_LEVEL?: string;
  PBKDF2_ITERATIONS?: string;

  // secrets (`wrangler secret put` / `.dev.vars`)
  SESSION_COOKIE_SECRET: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_FROM?: string;
}

/** Comma-separated list of absolute origins, e.g. for CORS. */
const originList = z
  .string()
  .min(1, 'at least one origin is required')
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .url('each origin must be an absolute URL')
          // An Origin header is scheme + host + port, never a path.
          .refine((value) => !value.endsWith('/'), 'must not end with a slash'),
      )
      .min(1),
  );

const envSchema = z.object({
  environment: z.enum(['development', 'staging', 'production']),
  /** Origins allowed by CORS and accepted by the CSRF origin check. */
  appOrigins: originList,
  /** Public base URL of the UI, used to build password-reset links. */
  appBaseUrl: z.string().url(),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Raised over time; stored with each hash so old hashes keep verifying. */
  pbkdf2Iterations: z.coerce.number().int().min(10_000).max(1_000_000).default(100_000),
  sessionCookieSecret: z.string().min(32, 'must be at least 32 characters'),
  /** `null` when no SMTP values are configured: mail is then disabled. */
  smtp: z
    .object({
      host: z.string().min(1),
      port: z.coerce.number().int().min(1).max(65_535),
      user: z.string().min(1),
      password: z.string().min(1),
      from: z.string().min(1),
    })
    .nullable(),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validates the bindings. Throws on the first request after a bad deploy
 * instead of letting the API half-work.
 */
export function loadEnv(bindings: Bindings): AppEnv {
  const smtpConfigured = Boolean(
    bindings.SMTP_HOST ?? bindings.SMTP_USER ?? bindings.SMTP_PASSWORD ?? bindings.SMTP_FROM,
  );

  const result = envSchema.safeParse({
    environment: bindings.ENVIRONMENT,
    appOrigins: bindings.APP_ORIGIN,
    appBaseUrl: bindings.APP_BASE_URL,
    logLevel: bindings.LOG_LEVEL ?? 'info',
    pbkdf2Iterations: bindings.PBKDF2_ITERATIONS ?? 100_000,
    sessionCookieSecret: bindings.SESSION_COOKIE_SECRET,
    smtp: smtpConfigured
      ? {
          host: bindings.SMTP_HOST,
          port: bindings.SMTP_PORT,
          user: bindings.SMTP_USER,
          password: bindings.SMTP_PASSWORD,
          from: bindings.SMTP_FROM,
        }
      : null,
  });

  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid Worker environment: ${problems}`);
  }

  if (!bindings.HYPERDRIVE?.connectionString) {
    throw new Error('Invalid Worker environment: the HYPERDRIVE binding is missing');
  }

  return result.data;
}

let cached: AppEnv | undefined;

/** Cached per isolate -- bindings never change within one. */
export function getEnv(bindings: Bindings): AppEnv {
  cached ??= loadEnv(bindings);
  return cached;
}

/** Test seam: forget the cached env. */
export function resetEnvCache(): void {
  cached = undefined;
}
