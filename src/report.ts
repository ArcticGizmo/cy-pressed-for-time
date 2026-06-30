import type { SpecOutcome, WorkerResult } from './types';

export interface RunSummary {
  /** Final per-spec outcomes (after retries). */
  outcomes: SpecOutcome[];
  /** Every worker run, including retry runs, for the per-worker table. */
  workerResults: WorkerResult[];
  totalSpecs: number;
  passedSpecs: number;
  failedSpecs: number;
  /** Specs that needed more than one attempt. */
  retriedSpecs: number;
  /** Specs that failed first but passed on a retry. */
  recoveredSpecs: number;
  totalTests: number;
  totalPassed: number;
  totalFailed: number;
  /** True if any spec finally failed (drives the process exit code). */
  failed: boolean;
}

export function summarize(outcomes: SpecOutcome[], workerResults: WorkerResult[]): RunSummary {
  const passedSpecs = outcomes.filter((o) => o.passed).length;
  const retriedSpecs = outcomes.filter((o) => o.attempts > 1).length;
  const recoveredSpecs = outcomes.filter((o) => o.passed && o.attempts > 1).length;

  return {
    outcomes,
    workerResults,
    totalSpecs: outcomes.length,
    passedSpecs,
    failedSpecs: outcomes.length - passedSpecs,
    retriedSpecs,
    recoveredSpecs,
    totalTests: outcomes.reduce((n, o) => n + o.tests, 0),
    totalPassed: outcomes.reduce((n, o) => n + o.passes, 0),
    totalFailed: outcomes.reduce((n, o) => n + o.failures, 0),
    failed: passedSpecs < outcomes.length,
  };
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

/** Print a per-worker table plus spec-level totals. */
export function printSummary(summary: RunSummary, log: (msg: string) => void = console.log): void {
  const rows = summary.workerResults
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
  if (summary.retriedSpecs > 0) {
    log(
      `Retries: ${summary.retriedSpecs} spec(s) retried, ` +
        `${summary.recoveredSpecs} recovered on another instance.`,
    );
  }
  log(
    `Total: ${summary.passedSpecs}/${summary.totalSpecs} spec(s) passed ` +
      `(${summary.totalPassed}/${summary.totalTests} tests) — ` +
      `${summary.failed ? 'FAILED' : 'PASSED'}`,
  );
}
