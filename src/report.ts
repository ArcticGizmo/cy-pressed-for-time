import type { WorkerResult } from './types';

export interface RunSummary {
  results: WorkerResult[];
  totalSpecs: number;
  totalTests: number;
  totalPassed: number;
  totalFailed: number;
  /** True if any worker failed tests or could not run. */
  failed: boolean;
}

export function summarize(results: WorkerResult[]): RunSummary {
  const totalSpecs = results.reduce((n, r) => n + r.specResults.length, 0);
  const totalTests = results.reduce((n, r) => n + r.totalTests, 0);
  const totalPassed = results.reduce((n, r) => n + r.totalPassed, 0);
  const totalFailed = results.reduce((n, r) => n + r.totalFailed, 0);
  const failed = results.some((r) => r.status !== 'passed');
  return { results, totalSpecs, totalTests, totalPassed, totalFailed, failed };
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

/** Print a per-worker table plus totals. */
export function printSummary(summary: RunSummary, log: (msg: string) => void = console.log): void {
  const rows = summary.results
    .slice()
    .sort((a, b) => a.slotIndex - b.slotIndex)
    .map((r) => ({
      slot: `${r.instanceName}#${r.slotIndex}`,
      status: r.status,
      tests: `${r.totalPassed}/${r.totalTests}`,
      failed: String(r.totalFailed),
      time: `${(r.durationMs / 1000).toFixed(1)}s`,
      note: r.status === 'error' ? (r.message ?? 'error') : '',
    }));

  const wSlot = Math.max(6, ...rows.map((r) => r.slot.length));
  const wStatus = Math.max(6, ...rows.map((r) => r.status.length));
  const wTests = Math.max(5, ...rows.map((r) => r.tests.length));

  log('');
  log(`${pad('WORKER', wSlot)}  ${pad('STATUS', wStatus)}  ${pad('TESTS', wTests)}  FAIL  TIME`);
  for (const r of rows) {
    let line = `${pad(r.slot, wSlot)}  ${pad(r.status, wStatus)}  ${pad(r.tests, wTests)}  ${pad(r.failed, 4)}  ${r.time}`;
    if (r.note) line += `  ${r.note}`;
    log(line);
  }
  log('');
  log(
    `Total: ${summary.totalPassed}/${summary.totalTests} tests passed across ` +
      `${summary.totalSpecs} spec(s) — ${summary.failed ? 'FAILED' : 'PASSED'}`,
  );
}
