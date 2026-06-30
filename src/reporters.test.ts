import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { summarize } from './report';
import { toJUnitXml, toJsonReport, writeReports } from './reporters';
import type { SpecOutcome } from './types';

const outcomes: SpecOutcome[] = [
  { spec: 'a.cy.ts', passed: true, instance: 'alpha', attempts: 1, tests: 2, passes: 2, failures: 0, durationMs: 1000 },
  { spec: 'b.cy.ts', passed: false, instance: 'beta', attempts: 2, tests: 3, passes: 1, failures: 2, durationMs: 2000 },
];
const summary = summarize(outcomes, []);

describe('toJsonReport', () => {
  it('serializes totals and outcomes', () => {
    const parsed = JSON.parse(toJsonReport(summary)) as {
      failed: boolean;
      totals: Record<string, number>;
      outcomes: unknown[];
    };
    expect(parsed.failed).toBe(true);
    expect(parsed.totals.specs).toBe(2);
    expect(parsed.totals.failedTests).toBe(2);
    expect(parsed.totals.retriedSpecs).toBe(1);
    expect(parsed.outcomes).toHaveLength(2);
  });
});

describe('toJUnitXml', () => {
  it('groups by instance and marks failures', () => {
    const xml = toJUnitXml(summary);
    expect(xml).toContain('<testsuites name="cypress-pool-runner" tests="2" failures="1">');
    expect(xml).toContain('<testsuite name="alpha" tests="1" failures="0">');
    expect(xml).toContain('<testsuite name="beta" tests="1" failures="1">');
    expect(xml).toContain('<failure');
    // The passing spec is a self-closed testcase with no failure child.
    expect(xml).toContain('name="a.cy.ts" classname="alpha" time="1.000"></testcase>');
  });
});

describe('writeReports', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cpr-report-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('writes only the configured files', async () => {
    const written = await writeReports(summary, { json: 'out/report.json' }, tmp);
    expect(written).toEqual(['out/report.json']);
    expect(readFileSync(join(tmp, 'out/report.json'), 'utf8')).toContain('"specs": 2');
  });

  it('writes nothing when no report is configured', async () => {
    expect(await writeReports(summary, undefined, tmp)).toEqual([]);
  });
});
