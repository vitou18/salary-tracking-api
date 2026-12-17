import { hashPassword, verifyPassword, type PasswordPolicy } from '../../lib/password';
import type { z } from '../../lib/zod';
import type { pbkdf2ResponseSchema } from './diagnostics.schema';

type Pbkdf2Report = z.infer<typeof pbkdf2ResponseSchema>;

/**
 * PLAN 0.3: measure PBKDF2 on the Worker and pick the highest iteration count
 * that fits the plan's CPU limit.
 *
 * WebCrypto's deriveBits is the dominant cost of a sign-in, so this times a
 * real hash and a real verify rather than estimating.
 */
export async function measurePbkdf2(
  policy: PasswordPolicy,
  samples: number,
): Promise<Pbkdf2Report> {
  const { iterations } = policy;
  const password = 'correct horse battery staple';

  const hashTimings: number[] = [];
  const verifyTimings: number[] = [];
  let stored = '';

  for (let i = 0; i < samples; i += 1) {
    const hashStart = performance.now();
    stored = await hashPassword(password, policy);
    hashTimings.push(performance.now() - hashStart);

    const verifyStart = performance.now();
    await verifyPassword(password, stored, policy);
    verifyTimings.push(performance.now() - verifyStart);
  }

  const hashMsMedian = median(hashTimings);
  const verifyMsMedian = median(verifyTimings);
  // A sign-in verifies once. A registration hashes once. The worse of the two
  // is what has to fit, so report hash + verify as the upper bound.
  const signInMsMedian = round(hashMsMedian + verifyMsMedian);
  const fitsFreePlan = verifyMsMedian < 10;

  return {
    iterations,
    samples,
    hashMsMedian: round(hashMsMedian),
    hashMsMax: round(Math.max(...hashTimings)),
    verifyMsMedian: round(verifyMsMedian),
    signInMsMedian,
    fitsFreePlan,
    note: fitsFreePlan
      ? `A verify takes ${round(verifyMsMedian)} ms of CPU, inside the 10 ms free-plan budget.`
      : `A verify takes ${round(verifyMsMedian)} ms of CPU, over the 10 ms free-plan budget. ` +
        'Either move to the Workers paid plan (30 s CPU) or lower PBKDF2_ITERATIONS.',
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
