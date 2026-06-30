import { fork, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { allocateSlots } from './pool';
import { createLogger } from './log';
import { summarize, type RunSummary } from './report';
import { discoverSpecs, distributeByTimings, distributeRoundRobin } from './specs';
import {
  loadTimings,
  mergeTimings,
  saveTimings,
  timingsThreshold,
  type Timings,
} from './timings';
import type { PoolRunnerConfig, Slot, WorkerJob, WorkerResult } from './types';

const DEFAULT_TIMINGS_FILE = '.cypress-pool-runner/timings.json';

function defaultWorkerModule(): string {
  return fileURLToPath(new URL('./worker.js', import.meta.url));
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

/** Build a plan and execute it: fork one worker per job with injected env. */
export async function runPool(
  config: PoolRunnerConfig,
  options: RunPoolOptions = {},
): Promise<RunSummary> {
  const cwd = options.cwd ?? process.cwd();
  const workerModule = options.workerModule ?? defaultWorkerModule();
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

  let results: WorkerResult[];
  try {
    results = await Promise.all(
      plan.jobs.map((job) => runWorker(workerModule, job, config, cwd, children)),
    );
  } finally {
    process.off('SIGINT', killAll);
    process.off('SIGTERM', killAll);
  }

  await persistTimings(plan, results, cwd);
  return summarize(results);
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
    console.warn(`⚠ Could not write timings file: ${err instanceof Error ? err.message : err}`);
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
        resolve({
          slotIndex: slot.index,
          instanceName: slot.entry.name,
          status: 'error',
          message: `worker exited (code ${code ?? 'null'}) without reporting results`,
          totalTests: 0,
          totalPassed: 0,
          totalFailed: 0,
          failedSpecs: [...specs],
          specResults: [],
          durationMs: 0,
          baseUrl: slot.entry.env.CYPRESS_BASE_URL,
        });
      }
    });
    child.send(job);
  });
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
