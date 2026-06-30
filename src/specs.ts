import { glob } from 'tinyglobby';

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
