import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { SpecResult } from './types';

/** Map of spec path → last recorded duration in milliseconds. */
export type Timings = Record<string, number>;

const DEFAULT_THRESHOLD = 0.1;

/** Resolve the (possibly relative) timings file against `cwd`. */
export function resolveTimingsPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : resolve(cwd, file);
}

/** Read the timings file, tolerating a missing or malformed file (→ empty). */
export async function loadTimings(file: string, cwd: string): Promise<Timings> {
  try {
    const raw = await readFile(resolveTimingsPath(file, cwd), 'utf8');
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return {};
    const out: Timings = {};
    for (const [spec, value] of Object.entries(data as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        out[spec] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Write timings with sorted keys for stable diffs. */
export async function saveTimings(file: string, cwd: string, timings: Timings): Promise<void> {
  const path = resolveTimingsPath(file, cwd);
  const sorted: Timings = {};
  for (const key of Object.keys(timings).sort()) sorted[key] = timings[key] as number;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}

export interface MergeResult {
  merged: Timings;
  changed: boolean;
}

/** Read the drift threshold from env (parity with cypress-split), else default. */
export function timingsThreshold(): number {
  const raw = process.env.CPR_TIMINGS_THRESHOLD;
  if (raw === undefined) return DEFAULT_THRESHOLD;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_THRESHOLD;
}

/**
 * Merge fresh spec durations into existing timings. A spec is updated only when
 * it is new or its duration drifted by more than `threshold` (relative), so an
 * unchanged suite leaves the file untouched.
 */
export function mergeTimings(
  existing: Timings,
  results: SpecResult[],
  threshold: number = DEFAULT_THRESHOLD,
): MergeResult {
  const merged: Timings = { ...existing };
  let changed = false;

  for (const result of results) {
    const previous = merged[result.spec];
    if (previous === undefined) {
      merged[result.spec] = result.durationMs;
      changed = true;
      continue;
    }
    const drift =
      previous === 0
        ? result.durationMs === 0
          ? 0
          : 1
        : Math.abs(result.durationMs - previous) / previous;
    if (drift > threshold) {
      merged[result.spec] = result.durationMs;
      changed = true;
    }
  }

  return { merged, changed };
}
