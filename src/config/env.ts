import { z } from 'zod';

/**
 * Shape of the bindings Cloudflare hands the Worker.
 *
 * Bindings (HYPERDRIVE, rate limiters) are objects, not strings, so they are
 * declared structurally and only checked for presence. Everything else is a
 * plain string from `[vars]` or `wrangler secret put`.
 */
export interface Bindings {
  // Hyperdrive binding -> Supabase Postgres
  HYPERDRIVE: Hyperdrive;

  // Workers Rate Limiting bindings
  RATE_LIMITER?: RateLimiterBinding;
  AUTH_RATE_LIMITER?: RateLimiterBinding;

  // vars
  ENVIRONMENT: string;
  APP_ORIGIN: string;
  APP_BASE_URL: string;
  LOG_LEVEL?: string;
  PBKDF2_ITERATIONS?: string;

  // secrets
  SESSION_COOKIE_SECRET: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  SMTP_FROM?: string;
}

export interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

const csvOrigins = z
  .string()
  .min(1, 'at least one origin is required')
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .pipe(z.array(z.string().url('each origin must be an absolute URL')).min(1));

const envSchema = z.object({
  environment: z.enum(['development', 'staging', 'production']),
  /** Origins allowed by CORS and accepted by the CSRF check. */
  appOrigins: csvOrigins,
  /** Public base URL of the app, used to build password-reset links. */
  appBaseUrl: z.string().url(),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Raised over time; stored with each hash so old hashes keep working. */
  pbkdf2Iterations: z.coerce.number().int().min(10_000).max(1_000_000).default(100_000),
  sessionCookieSecret: z.string().min(32, 'must be at least 32 characters'),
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
 * Validates the bindings once per isolate. Throws on the first request if a
 * value is missing or malformed, so a bad deploy fails loudly instead of
 * half-working.
 */
export function loadEnv(bindings: Bindings): AppEnv {
  const smtpGiven = Boolean(
    bindings.SMTP_HOST ?? bindings.SMTP_USER ?? bindings.SMTP_PASSWORD ?? bindings.SMTP_FROM,
  );

  const result = envSchema.safeParse({
    environment: bindings.ENVIRONMENT,
    appOrigins: bindings.APP_ORIGIN,
    appBaseUrl: bindings.APP_BASE_URL,
    logLevel: bindings.LOG_LEVEL ?? 'info',
    pbkdf2Iterations: bindings.PBKDF2_ITERATIONS ?? 100_000,
    sessionCookieSecret: bindings.SESSION_COOKIE_SECRET,
    smtp: smtpGiven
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
    throw new Error('Invalid Worker environment: HYPERDRIVE binding is missing');
  }

  return result.data;
}

let cached: AppEnv | undefined;

/** Cached per isolate; the bindings never change within one. */
export function getEnv(bindings: Bindings): AppEnv {
  cached ??= loadEnv(bindings);
  return cached;
}

/** Test seam: forget the cached env. */
export function resetEnvCache(): void {
  cached = undefined;
}
