import { describe, it, expect } from 'vitest';
import { distributeByTimings, distributeRoundRobin } from './specs';

describe('distributeRoundRobin', () => {
  it('round-robins sorted specs into N buckets', () => {
    expect(distributeRoundRobin(['e', 'a', 'd', 'b', 'c'], 2)).toEqual([
      ['a', 'c', 'e'],
      ['b', 'd'],
    ]);
  });

  it('produces empty buckets when there are fewer specs than slots', () => {
    expect(distributeRoundRobin(['a'], 3)).toEqual([['a'], [], []]);
  });

  it('returns no buckets for a non-positive slot count', () => {
    expect(distributeRoundRobin(['a', 'b'], 0)).toEqual([]);
  });
});

describe('distributeByTimings (LPT)', () => {
  it('balances total duration, isolating one heavy spec', () => {
    const buckets = distributeByTimings(['a', 'b', 'c', 'd'], 2, { a: 10, b: 10, c: 10, d: 70 });
    // d (70) alone balances against a+b+c (30).
    expect(buckets).toContainEqual(['d']);
    const other = buckets.find((b) => !b.includes('d'));
    expect(other?.sort()).toEqual(['a', 'b', 'c']);
  });

  it('assigns the average duration to specs with no recorded timing', () => {
    const buckets = distributeByTimings(['a', 'b'], 2, { a: 100 });
    // b inherits the average (100), so each bucket gets one spec.
    expect(buckets.map((b) => b.length).sort()).toEqual([1, 1]);
  });
});
