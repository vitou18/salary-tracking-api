import { z } from '../../lib/zod';

/** `GET /diagnostics/pbkdf2?iterations=100000&samples=5` */
export const pbkdf2QuerySchema = z.object({
  iterations: z.coerce.number().int().min(1_000).max(2_000_000).default(100_000),
  samples: z.coerce.number().int().min(1).max(20).default(5),
});

export const pbkdf2ResponseSchema = z.object({
  iterations: z.number().int(),
  samples: z.number().int(),
  hashMsMedian: z.number(),
  hashMsMax: z.number(),
  verifyMsMedian: z.number(),
  /** Hash + verify at the median, which is what a sign-in actually costs. */
  signInMsMedian: z.number(),
  /** Against the 10 ms CPU budget of the Workers free plan (PLAN section 12). */
  fitsFreePlan: z.boolean(),
  note: z.string(),
});

/** `POST /diagnostics/test-email` */
export const testEmailBodySchema = z.object({
  to: z.string().email(),
});

export const testEmailResponseSchema = z.object({
  sent: z.boolean(),
  reason: z.string().optional(),
  messageId: z.string().optional(),
  durationMs: z.number(),
});
