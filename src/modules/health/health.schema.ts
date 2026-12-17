import { z } from '../../lib/zod';

/**
 * PLAN 0.3: `GET /health` proves Express, Hyperdrive and postgres.js all work
 * together on Workers. Cloudflare's health check polls it too (PLAN M11).
 */
export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']).openapi({ example: 'ok' }),
  /** `ok` means `select 1` came back through Hyperdrive. */
  database: z.enum(['ok', 'error']).openapi({ example: 'ok' }),
  environment: z.enum(['development', 'staging', 'production']).openapi({ example: 'production' }),
  /** Round trip to Postgres, in milliseconds. */
  databaseLatencyMs: z.number().int().nonnegative().openapi({ example: 12 }),
  time: z.string().datetime().openapi({ example: '2026-12-17T03:14:15.000Z' }),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
