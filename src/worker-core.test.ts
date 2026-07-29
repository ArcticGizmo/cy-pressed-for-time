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

  it('carries the screenshot paths Cypress resolved', () => {
    // Reporting these is what frees a consumer from having to know where the project's
    // `screenshotsFolder` points — Cypress has already resolved it.
    const result = normalizeCypressResult(
      job,
      {
        status: 'finished',
        runs: [
          {
            spec: { relative: 'b.cy.ts' },
            stats: { failures: 1 },
            screenshots: [
              { path: 'C:\\proj\\shots\\b.cy.ts\\suite -- fails (failed).png' },
              { path: '' },
              {},
            ],
          },
        ],
      },
      { durationMs: 1 },
    );

    // Blank and absent paths are dropped rather than surfaced as empty strings.
    expect(result.specResults[0]?.screenshots).toEqual([
      'C:\\proj\\shots\\b.cy.ts\\suite -- fails (failed).png',
    ]);
  });

  it('reports no screenshots when the run captured none', () => {
    const result = normalizeCypressResult(
      job,
      { status: 'finished', runs: [{ spec: { relative: 'x.cy.ts' }, stats: { failures: 0 } }] },
      { durationMs: 1 },
    );
    expect(result.specResults[0]?.screenshots).toEqual([]);
  });

  it('normalizes Windows spec paths to POSIX so spec identity is stable', () => {
    // Real Cypress on Windows reports `cypress\e2e\a.cy.ts`, but every other part of the
    // runner identifies a spec by the forward-slash path the glob produced. Without this
    // the timings file is keyed differently from how it is looked up, and timings-based
    // distribution silently degrades to the unknown-spec average on Windows.
    const result = normalizeCypressResult(
      job,
      {
        status: 'finished',
        runs: [
          { spec: { relative: 'cypress\\e2e\\a.cy.ts' }, stats: { failures: 0, duration: 10 } },
          { spec: { relative: 'cypress\\e2e\\b.cy.ts' }, stats: { failures: 1, duration: 20 } },
        ],
      },
      { durationMs: 30 },
    );
    expect(result.specResults.map((s) => s.spec)).toEqual([
      'cypress/e2e/a.cy.ts',
      'cypress/e2e/b.cy.ts',
    ]);
    expect(result.failedSpecs).toEqual(['cypress/e2e/b.cy.ts']);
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
