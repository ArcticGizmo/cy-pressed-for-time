import { describe, it, expect } from 'vitest';
import { allocateSlots } from './pool';
import type { PoolEntry } from './types';

const entry = (name: string, extra: Partial<PoolEntry> = {}): PoolEntry => ({
  name,
  env: {},
  ...extra,
});

function countByName(slots: { entry: PoolEntry }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const slot of slots) counts[slot.entry.name] = (counts[slot.entry.name] ?? 0) + 1;
  return counts;
}

describe('allocateSlots', () => {
  it('distributes slots proportionally to weight', () => {
    const { slots } = allocateSlots([entry('a', { weight: 3 }), entry('b', { weight: 1 })], 8);
    expect(slots).toHaveLength(8);
    expect(countByName(slots)).toEqual({ a: 6, b: 2 });
  });

  it('defaults missing weights to 1 (even split)', () => {
    const { slots } = allocateSlots([entry('a'), entry('b')], 4);
    expect(countByName(slots)).toEqual({ a: 2, b: 2 });
  });

  it('allows a single instance to be shared across many slots', () => {
    const { slots } = allocateSlots([entry('solo')], 5);
    expect(slots).toHaveLength(5);
    expect(countByName(slots)).toEqual({ solo: 5 });
  });

  it('honors a per-instance cap and redistributes the overflow', () => {
    const { slots } = allocateSlots(
      [entry('a', { weight: 10, maxConcurrency: 2 }), entry('b', { weight: 1 })],
      5,
    );
    expect(countByName(slots)).toEqual({ a: 2, b: 3 });
  });

  it('warns and reduces concurrency when caps make it infeasible', () => {
    const { slots, warnings } = allocateSlots(
      [entry('a', { maxConcurrency: 1 }), entry('b', { maxConcurrency: 1 })],
      5,
    );
    expect(slots).toHaveLength(2);
    expect(warnings.some((w) => w.includes('exceeds total per-instance capacity'))).toBe(true);
  });

  it('gives a weight-0 instance no slots and assigns the rest elsewhere', () => {
    const { slots } = allocateSlots([entry('a', { weight: 0 }), entry('b', { weight: 1 })], 4);
    expect(countByName(slots)).toEqual({ b: 4 });
  });

  it('caps below concurrency reduce worker count rather than over-sharing', () => {
    const { slots } = allocateSlots(
      [entry('a', { maxConcurrency: 1 }), entry('b', { maxConcurrency: 2 })],
      10,
    );
    expect(slots).toHaveLength(3);
  });

  it('warns when an instance gets zero slots due to low concurrency', () => {
    const { warnings } = allocateSlots([entry('a', { weight: 100 }), entry('b', { weight: 1 })], 1);
    expect(warnings.some((w) => w.includes('"b"') && w.includes('0 slots'))).toBe(true);
  });

  it('rejects invalid concurrency', () => {
    expect(() => allocateSlots([entry('a')], 0)).toThrow(/positive integer/);
  });

  it('rejects an empty pool', () => {
    expect(() => allocateSlots([], 2)).toThrow(/at least one entry/);
  });
});
