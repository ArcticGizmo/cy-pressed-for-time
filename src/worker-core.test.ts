import { describe, it, expect } from 'vitest';
import { normalizeCypressResult } from './worker-core';
import type { WorkerJob } from './types';

const job: WorkerJob = { slotIndex: 0, instanceName: 'a', specs: ['x.cy.ts', 'y.cy.ts'] };

describe('normalizeCypressResult', () => {
  it('summarizes a finished run and lists failed specs', () => {
    const result = normalizeCypressResult(
      job,
      {
        status: 'finished',
        runs: [
          { spec: { relative: 'x.cy.ts' }, stats: { failures: 0, duration: 10 } },
          { spec: { relative: 'y.cy.ts' }, stats: { failures: 2, duration: 20 } },
        ],
      },
      { baseUrl: 'http://a', durationMs: 30 },
    );
    expect(result.status).toBe('failed');
    expect(result.totalTests).toBe(2);
    expect(result.totalPassed).toBe(1);
    expect(result.totalFailed).toBe(1);
    expect(result.failedSpecs).toEqual(['y.cy.ts']);
    expect(result.baseUrl).toBe('http://a');
  });

  it('marks status "passed" when nothing failed', () => {
    const result = normalizeCypressResult(
      job,
      { status: 'finished', runs: [{ spec: { relative: 'x.cy.ts' }, stats: { failures: 0 } }] },
      { durationMs: 5 },
    );
    expect(result.status).toBe('passed');
    expect(result.failedSpecs).toEqual([]);
  });

  it('treats a top-level "failed" status as an error (could not run)', () => {
    const result = normalizeCypressResult(
      job,
      { status: 'failed', message: 'No spec files found' },
      { durationMs: 1 },
    );
    expect(result.status).toBe('error');
    expect(result.message).toMatch(/No spec files/);
    expect(result.failedSpecs).toEqual(job.specs);
  });
});
