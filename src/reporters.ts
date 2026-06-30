import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { RunSummary } from './report';
import type { ReportConfig, SpecOutcome } from './types';

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Stable JSON summary for machine consumption (CI, dashboards). */
export function toJsonReport(summary: RunSummary): string {
  const report = {
    failed: summary.failed,
    totals: {
      specs: summary.totalSpecs,
      passedSpecs: summary.passedSpecs,
      failedSpecs: summary.failedSpecs,
      retriedSpecs: summary.retriedSpecs,
      recoveredSpecs: summary.recoveredSpecs,
      tests: summary.totalTests,
      passedTests: summary.totalPassed,
      failedTests: summary.totalFailed,
    },
    outcomes: summary.outcomes,
    workers: summary.workerResults,
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}

/** JUnit XML built from final per-spec outcomes, grouped by instance. */
export function toJUnitXml(summary: RunSummary): string {
  const byInstance = new Map<string, SpecOutcome[]>();
  for (const outcome of summary.outcomes) {
    const group = byInstance.get(outcome.instance) ?? [];
    group.push(outcome);
    byInstance.set(outcome.instance, group);
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="cypress-pool-runner" tests="${summary.totalSpecs}" failures="${summary.failedSpecs}">`,
  ];

  for (const [instance, outcomes] of byInstance) {
    const failures = outcomes.filter((o) => !o.passed).length;
    lines.push(
      `  <testsuite name="${xmlEscape(instance)}" tests="${outcomes.length}" failures="${failures}">`,
    );
    for (const outcome of outcomes) {
      const time = (outcome.durationMs / 1000).toFixed(3);
      const open = `    <testcase name="${xmlEscape(outcome.spec)}" classname="${xmlEscape(instance)}" time="${time}">`;
      if (outcome.passed) {
        lines.push(`${open}</testcase>`);
      } else {
        lines.push(open);
        lines.push(
          `      <failure message="${xmlEscape(`${outcome.failures} failing test(s)`)}">` +
            `attempts: ${outcome.attempts}</failure>`,
        );
        lines.push('    </testcase>');
      }
    }
    lines.push('  </testsuite>');
  }

  lines.push('</testsuites>');
  return `${lines.join('\n')}\n`;
}

async function writeOut(file: string, content: string, cwd: string): Promise<void> {
  const path = isAbsolute(file) ? file : resolve(cwd, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}

/** Write configured report files; returns the paths written. */
export async function writeReports(
  summary: RunSummary,
  report: ReportConfig | undefined,
  cwd: string,
): Promise<string[]> {
  if (!report) return [];
  const written: string[] = [];
  if (report.json) {
    await writeOut(report.json, toJsonReport(summary), cwd);
    written.push(report.json);
  }
  if (report.junit) {
    await writeOut(report.junit, toJUnitXml(summary), cwd);
    written.push(report.junit);
  }
  return written;
}
