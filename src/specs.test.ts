import { describe, it, expect } from 'vitest';
import { distributeRoundRobin } from './specs';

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
