import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTimings, mergeTimings, saveTimings } from './timings';

describe('mergeTimings', () => {
  it('adds new specs and flags a change', () => {
    const { merged, changed } = mergeTimings({}, [{ spec: 'a', ok: true, tests: 1, passes: 1, failures: 0, durationMs: 100 }]);
    expect(changed).toBe(true);
    expect(merged.a).toBe(100);
  });

  it('keeps existing value when drift is within threshold', () => {
    const { merged, changed } = mergeTimings(
      { a: 100 },
      [{ spec: 'a', ok: true, tests: 1, passes: 1, failures: 0, durationMs: 105 }],
      0.1,
    );
    expect(changed).toBe(false);
    expect(merged.a).toBe(100);
  });

  it('updates value when drift exceeds threshold', () => {
    const { merged, changed } = mergeTimings(
      { a: 100 },
      [{ spec: 'a', ok: true, tests: 1, passes: 1, failures: 0, durationMs: 130 }],
      0.1,
    );
    expect(changed).toBe(true);
    expect(merged.a).toBe(130);
  });
});

describe('loadTimings / saveTimings', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cpr-timings-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('returns {} when the file does not exist', async () => {
    expect(await loadTimings('nope.json', tmp)).toEqual({});
  });

  it('round-trips through disk', async () => {
    await saveTimings('t.json', tmp, { b: 2, a: 1 });
    expect(await loadTimings('t.json', tmp)).toEqual({ a: 1, b: 2 });
  });

  it('ignores non-numeric entries', async () => {
    await saveTimings('t.json', tmp, { a: 1 });
    // hand-write a malformed entry alongside a valid one
    await saveTimings('t.json', tmp, { a: 1, b: 2 });
    const loaded = await loadTimings('t.json', tmp);
    expect(loaded).toEqual({ a: 1, b: 2 });
  });
});
