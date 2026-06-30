import { fork, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { allocateSlots } from './pool';
import { createLogger } from './log';
import { summarize, type RunSummary } from './report';
import { writeReports } from './reporters';
import { discoverSpecs, distributeByTimings, distributeRoundRobin } from './specs';
import {
  loadTimings,
  mergeTimings,
  saveTimings,
  timingsThreshold,
  type Timings,
} from './timings';
import type {
  PoolEntry,
  PoolRunnerConfig,
  PoolRunnerHooks,
  Slot,
  SpecOutcome,
  WorkerJob,
  WorkerResult,
} from './types';

const DEFAULT_TIMINGS_FILE = '.cypress-pool-runner/timings.json';

function defaultWorkerModule(): string {
  return fileURLToPath(new URL('./worker.js', import.meta.url));
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface PlannedJob {
  slot: Slot;
  specs: string[];
}

export interface RunPlan {
  specs: string[];
  slots: Slot[];
  warnings: string[];
  /** Slots that actually have specs to run (empty buckets are dropped). */
  jobs: PlannedJob[];
  /** True when distribution used recorded timings; false on first-run fallback. */
  usedTimings: boolean;
  /** Timings loaded for this plan (for post-run merge). */
  timings: Timings;
  /** Resolved timings file path. */
  timingsFile: string;
}

export interface RunPoolOptions {
  cwd?: string;
  /** Override the forked worker module path (used in tests). */
  workerModule?: string;
}

/** Discover specs, allocate slots by weight, and assign specs to workers. */
export async function buildPlan(
  config: PoolRunnerConfig,
  cwd: string = process.cwd(),
): Promise<RunPlan> {
  const specs = await discoverSpecs(config.specs, cwd);
  if (specs.length === 0) {
    throw new Error(`No specs matched: ${JSON.stringify(config.specs)}`);
  }

  const { slots, warnings } = allocateSlots(config.pool, config.concurrency);

  const timingsFile = config.timingsFile ?? DEFAULT_TIMINGS_FILE;
  const timings = await loadTimings(timingsFile, cwd);
  const usedTimings = Object.keys(timings).length > 0;
  const buckets = usedTimings
    ? distributeByTimings(specs, slots.length, timings)
    : distributeRoundRobin(specs, slots.length);

  const jobs: PlannedJob[] = slots
    .map((slot, i) => ({ slot, specs: buckets[i] ?? [] }))
    .filter((job) => job.specs.length > 0);

  return { specs, slots, warnings, jobs, usedTimings, timings, timingsFile };
}

/** Build a plan and execute it, with hooks and retry-on-a-different-instance. */
export async function runPool(
  config: PoolRunnerConfig,
  options: RunPoolOptions = {},
): Promise<RunSummary> {
  const cwd = options.cwd ?? process.cwd();
  const workerModule = options.workerModule ?? defaultWorkerModule();
  const hooks = (config.hooks ?? {}) as PoolRunnerHooks;
  const plan = await buildPlan(config, cwd);

  for (const warning of plan.warnings) console.warn(`⚠ ${warning}`);
  const instances = new Set(plan.jobs.map((j) => j.slot.entry.name)).size;
  console.log(
    `Running ${plan.specs.length} spec(s) across ${plan.jobs.length} worker(s) ` +
      `over ${instances} instance(s) ` +
      `(${plan.usedTimings ? 'timings-balanced' : 'round-robin, no timings yet'}).`,
  );

  const children = new Set<ChildProcess>();
  const killAll = () => {
    for (const child of children) child.kill('SIGINT');
  };
  process.on('SIGINT', killAll);
  process.on('SIGTERM', killAll);

  try {
    if (hooks.beforeAll) await hooks.beforeAll();

    const firstResults = await runJobs(plan.jobs, workerModule, config, cwd, children, hooks);
    const allResults = [...firstResults];
    const outcomes = buildOutcomes(firstResults);

    const retries = config.retries ?? 0;
    for (let attempt = 1; attempt <= retries; attempt++) {
      const failed = [...outcomes.values()].filter((o) => !o.passed);
      if (failed.length === 0) break;
      console.log(
        `Retry ${attempt}/${retries}: re-running ${failed.length} failed spec(s) ` +
          `on a different instance...`,
      );
      const retryJobs = buildRetryJobs(failed, config.pool, plan.slots.length + allResults.length);
      const retryResults = await runJobs(retryJobs, workerModule, config, cwd, children, hooks);
      allResults.push(...retryResults);
      applyRetryOutcomes(outcomes, retryResults, attempt);
    }

    await persistTimings(plan, firstResults, cwd);

    const ordered = [...outcomes.values()].sort((a, b) => (a.spec < b.spec ? -1 : 1));
    const summary = summarize(ordered, allResults);

    const written = await writeReports(summary, config.report, cwd);
    for (const file of written) console.log(`Report written → ${file}`);

    return summary;
  } finally {
    if (hooks.afterAll) {
      try {
        await hooks.afterAll();
      } catch (err) {
        console.warn(`⚠ afterAll hook failed: ${errMessage(err)}`);
      }
    }
    process.off('SIGINT', killAll);
    process.off('SIGTERM', killAll);
  }
}

function runJobs(
  jobs: PlannedJob[],
  workerModule: string,
  config: PoolRunnerConfig,
  cwd: string,
  children: Set<ChildProcess>,
  hooks: PoolRunnerHooks,
): Promise<WorkerResult[]> {
  return Promise.all(
    jobs.map((job) => runSlotWorker(workerModule, job, config, cwd, children, hooks)),
  );
}

/** Run per-worker hooks around a forked worker. A failing beforeWorker fails the slot. */
async function runSlotWorker(
  workerModule: string,
  job: PlannedJob,
  config: PoolRunnerConfig,
  cwd: string,
  children: Set<ChildProcess>,
  hooks: PoolRunnerHooks,
): Promise<WorkerResult> {
  if (hooks.beforeWorker) {
    try {
      await hooks.beforeWorker(job.slot.entry);
    } catch (err) {
      return errorResult(job, `beforeWorker hook failed: ${errMessage(err)}`);
    }
  }

  const result = await runWorker(workerModule, job, config, cwd, children);

  if (hooks.afterWorker) {
    try {
      await hooks.afterWorker(job.slot.entry);
    } catch (err) {
      createLogger(`${job.slot.entry.name}#${job.slot.index}`, job.slot.index).line(
        `afterWorker hook failed: ${errMessage(err)}`,
      );
    }
  }
  return result;
}

function errorResult(job: PlannedJob, message: string): WorkerResult {
  return {
    slotIndex: job.slot.index,
    instanceName: job.slot.entry.name,
    status: 'error',
    message,
    totalTests: 0,
    totalPassed: 0,
    totalFailed: 0,
    failedSpecs: [...job.specs],
    specResults: [],
    durationMs: 0,
    baseUrl: job.slot.entry.env.CYPRESS_BASE_URL,
  };
}

function buildOutcomes(results: WorkerResult[]): Map<string, SpecOutcome> {
  const outcomes = new Map<string, SpecOutcome>();
  for (const result of results) {
    if (result.status === 'error') {
      for (const spec of result.failedSpecs) {
        outcomes.set(spec, {
          spec,
          passed: false,
          instance: result.instanceName,
          attempts: 1,
          tests: 0,
          passes: 0,
          failures: 0,
          durationMs: 0,
        });
      }
    } else {
      for (const sr of result.specResults) {
        outcomes.set(sr.spec, {
          spec: sr.spec,
          passed: sr.ok,
          instance: result.instanceName,
          attempts: 1,
          tests: sr.tests,
          passes: sr.passes,
          failures: sr.failures,
          durationMs: sr.durationMs,
        });
      }
    }
  }
  return outcomes;
}

/** Group failed specs onto instances different from where they failed. */
function buildRetryJobs(
  failed: SpecOutcome[],
  pool: PoolEntry[],
  startIndex: number,
): PlannedJob[] {
  const byInstance = new Map<string, { entry: PoolEntry; specs: string[] }>();
  let roundRobin = 0;
  for (const outcome of failed) {
    const others = pool.filter((e) => e.name !== outcome.instance);
    const candidates = others.length > 0 ? others : pool;
    const entry = candidates[roundRobin % candidates.length]!;
    roundRobin += 1;
    const group = byInstance.get(entry.name) ?? { entry, specs: [] };
    group.specs.push(outcome.spec);
    byInstance.set(entry.name, group);
  }

  let index = startIndex;
  return [...byInstance.values()].map((group) => ({
    slot: { index: index++, entry: group.entry },
    specs: group.specs,
  }));
}

function applyRetryOutcomes(
  outcomes: Map<string, SpecOutcome>,
  retryResults: WorkerResult[],
  attempt: number,
): void {
  for (const result of retryResults) {
    if (result.status === 'error') {
      for (const spec of result.failedSpecs) {
        const outcome = outcomes.get(spec);
        if (!outcome) continue;
        outcome.attempts = attempt + 1;
        outcome.instance = result.instanceName;
        outcome.passed = false;
      }
    } else {
      for (const sr of result.specResults) {
        const outcome = outcomes.get(sr.spec);
        if (!outcome) continue;
        outcome.attempts = attempt + 1;
        outcome.instance = result.instanceName;
        outcome.passed = sr.ok;
        outcome.tests = sr.tests;
        outcome.passes = sr.passes;
        outcome.failures = sr.failures;
        outcome.durationMs = sr.durationMs;
      }
    }
  }
}

function runWorker(
  workerModule: string,
  { slot, specs }: PlannedJob,
  config: PoolRunnerConfig,
  cwd: string,
  children: Set<ChildProcess>,
): Promise<WorkerResult> {
  const job: WorkerJob = {
    slotIndex: slot.index,
    instanceName: slot.entry.name,
    specs,
    cypress: config.cypress,
  };
  const logger = createLogger(`${slot.entry.name}#${slot.index}`, slot.index);
  const env = { ...process.env, ...slot.entry.env };

  return new Promise<WorkerResult>((resolve) => {
    const child = fork(workerModule, [], { cwd, env, stdio: ['inherit', 'pipe', 'pipe', 'ipc'] });
    children.add(child);
    pipeLines(child.stdout, logger.line);
    pipeLines(child.stderr, logger.line);

    let result: WorkerResult | undefined;
    child.on('message', (msg) => {
      result = msg as WorkerResult;
    });
    child.on('error', (err) => {
      logger.line(`worker process error: ${err.message}`);
    });
    child.on('exit', (code) => {
      children.delete(child);
      if (result) {
        resolve(result);
      } else {
        resolve(
          errorResult(
            { slot, specs },
            `worker exited (code ${code ?? 'null'}) without reporting results`,
          ),
        );
      }
    });
    child.send(job);
  });
}

/** Merge fresh durations into the timings file, writing only on meaningful drift. */
async function persistTimings(plan: RunPlan, results: WorkerResult[], cwd: string): Promise<void> {
  const specResults = results.flatMap((r) => r.specResults);
  if (specResults.length === 0) return;
  const { merged, changed } = mergeTimings(plan.timings, specResults, timingsThreshold());
  if (!changed) return;
  try {
    await saveTimings(plan.timingsFile, cwd, merged);
    console.log(`Updated spec timings → ${plan.timingsFile}`);
  } catch (err) {
    console.warn(`⚠ Could not write timings file: ${errMessage(err)}`);
  }
}

/** Forward a child stream to `sink` one line at a time. */
function pipeLines(stream: Readable | null, sink: (line: string) => void): void {
  if (!stream) return;
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      sink(buffer.slice(0, newline).replace(/\r$/, ''));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  });
  stream.on('end', () => {
    if (buffer.length > 0) sink(buffer);
  });
}
