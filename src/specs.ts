import { glob } from 'tinyglobby';
import type { Timings } from './timings';

/**
 * Discover spec files matching the configured glob(s), relative to `cwd`.
 * Results are sorted for deterministic distribution.
 */
export async function discoverSpecs(
  patterns: string | string[],
  cwd: string = process.cwd(),
): Promise<string[]> {
  const found = await glob(patterns, { cwd, onlyFiles: true, dot: false });
  return [...found].sort();
}

/**
 * Round-robin specs into `slotCount` buckets. Specs are sorted first so the
 * assignment is stable across runs. (Phase 2 replaces this with timings-based
 * bin-packing.)
 */
export function distributeRoundRobin(specs: string[], slotCount: number): string[][] {
  if (slotCount < 1) return [];
  const buckets: string[][] = Array.from({ length: slotCount }, () => []);
  [...specs].sort().forEach((spec, i) => {
    const bucket = buckets[i % slotCount];
    if (bucket) bucket.push(spec);
  });
  return buckets;
}

/**
 * Longest-processing-time (LPT) bin-packing: place specs (heaviest first) into
 * the currently-lightest bucket, balancing total duration per worker. Specs
 * with no recorded timing are assigned the average of known timings (or 1ms if
 * none are known), so unknown specs spread out instead of clumping.
 */
export function distributeByTimings(
  specs: string[],
  slotCount: number,
  timings: Timings,
): string[][] {
  if (slotCount < 1) return [];

  const known = Object.values(timings);
  const average = known.length > 0 ? known.reduce((a, b) => a + b, 0) / known.length : 1;

  const weighted = [...specs]
    .sort()
    .map((spec) => ({ spec, duration: timings[spec] ?? average }))
    .sort((a, b) => b.duration - a.duration || (a.spec < b.spec ? -1 : 1));

  const buckets = Array.from({ length: slotCount }, () => ({ specs: [] as string[], load: 0 }));
  for (const { spec, duration } of weighted) {
    let lightest = buckets[0]!;
    for (const bucket of buckets) {
      if (bucket.load < lightest.load) lightest = bucket;
    }
    lightest.specs.push(spec);
    lightest.load += duration;
  }
  return buckets.map((bucket) => bucket.specs);
}
