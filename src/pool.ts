import type { PoolEntry, Slot } from './types';

export interface AllocationResult {
  /** One slot per parallel worker, bound to its instance. */
  slots: Slot[];
  /** Non-fatal advisories (e.g. capacity could not satisfy concurrency). */
  warnings: string[];
}

/**
 * Largest-remainder (Hamilton) apportionment: distribute `total` whole units
 * across the given weights as proportionally as possible.
 */
function hamilton(total: number, weights: number[]): number[] {
  const n = weights.length;
  const base = new Array<number>(n).fill(0);
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || total <= 0) return base;

  const remainders: { i: number; frac: number }[] = [];
  let used = 0;
  for (let i = 0; i < n; i++) {
    const quota = (total * (weights[i] ?? 0)) / sum;
    const floor = Math.floor(quota);
    base[i] = floor;
    used += floor;
    remainders.push({ i, frac: quota - floor });
  }

  remainders.sort((a, b) => b.frac - a.frac);
  const leftover = total - used;
  for (let k = 0; k < leftover; k++) {
    const target = remainders[k % n];
    if (target) base[target.i] = (base[target.i] ?? 0) + 1;
  }
  return base;
}

/**
 * Allocate `concurrency` worker slots across the pool, proportional to each
 * entry's `weight`, honoring optional per-instance `maxConcurrency` caps.
 *
 * Sharing is fully supported: an instance can receive many slots. Caps are the
 * only limit, and they are opt-in. When caps make the requested concurrency
 * impossible, fewer slots are returned and a warning is emitted.
 */
export function allocateSlots(pool: PoolEntry[], concurrency: number): AllocationResult {
  if (pool.length === 0) {
    throw new Error('pool must contain at least one entry');
  }
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`concurrency must be a positive integer (got ${concurrency})`);
  }

  const entries = pool.map((entry) => {
    const weight = entry.weight ?? 1;
    if (weight < 0) {
      throw new Error(`weight for instance "${entry.name}" must be >= 0 (got ${weight})`);
    }
    if (entry.maxConcurrency !== undefined && entry.maxConcurrency < 1) {
      throw new Error(
        `maxConcurrency for instance "${entry.name}" must be >= 1 (got ${entry.maxConcurrency})`,
      );
    }
    return { entry, weight };
  });

  const warnings: string[] = [];
  const assigned = new Array<number>(entries.length).fill(0);
  let remaining = concurrency;

  // Iteratively apportion, dropping instances as they hit their cap.
  while (remaining > 0) {
    const candidates = entries
      .map((e, i) => ({ ...e, i }))
      .filter(({ entry, weight, i }) => {
        const cap = entry.maxConcurrency;
        return weight > 0 && (cap === undefined || (assigned[i] ?? 0) < cap);
      });
    if (candidates.length === 0) break;

    const alloc = hamilton(
      remaining,
      candidates.map((c) => c.weight),
    );

    let progressed = false;
    for (let k = 0; k < candidates.length; k++) {
      const candidate = candidates[k];
      if (!candidate) continue;
      const want = alloc[k] ?? 0;
      if (want <= 0) continue;
      const current = assigned[candidate.i] ?? 0;
      const capLeft =
        candidate.entry.maxConcurrency === undefined
          ? Number.POSITIVE_INFINITY
          : candidate.entry.maxConcurrency - current;
      const take = Math.min(want, capLeft);
      if (take > 0) {
        assigned[candidate.i] = current + take;
        remaining -= take;
        progressed = true;
      }
    }
    if (!progressed) break;
  }

  if (remaining > 0) {
    warnings.push(
      `Requested concurrency ${concurrency} exceeds total per-instance capacity; ` +
        `running with ${concurrency - remaining} worker(s).`,
    );
  }
  entries.forEach((e, i) => {
    if (e.weight > 0 && (assigned[i] ?? 0) === 0) {
      warnings.push(
        `Instance "${e.entry.name}" received 0 slots (concurrency too low for its weight).`,
      );
    }
  });

  // Expand counts into individual slots, interleaved across instances so a
  // round-robin spec assignment spreads work evenly.
  const slots: Slot[] = [];
  const counts = assigned.slice();
  let index = 0;
  let added = true;
  while (added) {
    added = false;
    for (let i = 0; i < entries.length; i++) {
      if ((counts[i] ?? 0) > 0) {
        const entry = entries[i];
        if (entry) {
          slots.push({ index: index++, entry: entry.entry });
          counts[i] = (counts[i] ?? 0) - 1;
          added = true;
        }
      }
    }
  }

  return { slots, warnings };
}
