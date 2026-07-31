import { fork, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DEFAULT_POOL } from './config';
import { allocateSlots } from './pool';
import {
  createEventLog,
  normalizeEvents,
  parseReporterLine,
  EVENTS_PROTOCOL,
  type EventLog,
  type EventStream,
  type ReporterPayload,
} from './events';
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
  EventsConfig,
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

/** Sits beside the built worker in `dist/`, and beside this file in `src/` during dev. */
function defaultReporterModule(): string {
  return fileURLToPath(new URL('./reporter.cjs', import.meta.url));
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
  /** Override the live reporter module path (used in tests). */
  reporterModule?: string;
  /** Override the generated run id (used in tests). */
  runId?: string;
}

/**
 * Everything a worker launch needs, threaded through the run in one object rather than
 * as a growing parameter list.
 */
interface RunContext {
  workerModule: string;
  /** Live reporter path to hand each worker, or undefined when live mode is off. */
  reporterModule?: string;
  config: PoolRunnerConfig;
  cwd: string;
  children: Set<ChildProcess>;
  hooks: PoolRunnerHooks;
  events: EventLog;
  /** True when NDJSON owns stdout, so human-readable output must be suppressed. */
  silent: boolean;
  /** Print an orchestrator-level line and record it as a worker-less `line` event. */
  note(text: string, stream?: EventStream): void;
}

/**
 * Decide whether workers should run under the live reporter. A reporter the user
 * configured themselves always wins — silently replacing it would change their output
 * format — so live mode steps aside with a warning.
 */
function resolveLiveReporter(
  events: EventsConfig | undefined,
  config: PoolRunnerConfig,
  options: RunPoolOptions,
  note: RunContext['note'],
): string | undefined {
  if (!events?.live) return undefined;
  if (config.cypress?.reporter) {
    note(
      `⚠ events.live ignored: cypress.reporter is already set to ` +
        `"${String(config.cypress.reporter)}".`,
      'stderr',
    );
    return undefined;
  }
  return options.reporterModule ?? defaultReporterModule();
}

function makeNote(events: EventLog, silent: boolean) {
  return (text: string, stream: EventStream = 'stdout'): void => {
    if (!silent) (stream === 'stderr' ? console.warn : console.log)(text);
    events.emit({ type: 'line', worker: null, stream, text });
  };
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

  const { slots, warnings } = allocateSlots(config.pool ?? DEFAULT_POOL, config.concurrency);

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

  const eventsConfig = normalizeEvents(config.events);
  const silent = eventsConfig?.stdout === true;
  const events = await createEventLog(eventsConfig, cwd, options.runId);
  const note = makeNote(events, silent);
  const startedAt = Date.now();

  try {
    return await execute();
  } catch (err) {
    events.emit({ type: 'run.failed', message: errMessage(err), durationMs: Date.now() - startedAt });
    throw err;
  } finally {
    await events.close();
  }

  async function execute(): Promise<RunSummary> {
    const plan = await buildPlan(config, cwd);
    const instanceNames = [...new Set(plan.jobs.map((j) => j.slot.entry.name))];

    // First, so a consumer can lay out its workers before any output arrives.
    events.emit({
      type: 'run.started',
      protocol: EVENTS_PROTOCOL,
      cwd,
      concurrency: config.concurrency,
      totalSpecs: plan.specs.length,
      workers: plan.jobs.length,
      instances: instanceNames,
      usedTimings: plan.usedTimings,
    });

    for (const warning of plan.warnings) note(`⚠ ${warning}`, 'stderr');
    note(
      `Running ${plan.specs.length} spec(s) across ${plan.jobs.length} worker(s) ` +
        `over ${instanceNames.length} instance(s) ` +
        `(${plan.usedTimings ? 'timings-balanced' : 'round-robin, no timings yet'}).`,
    );

    const children = new Set<ChildProcess>();
    const killAll = () => {
      for (const child of children) child.kill('SIGINT');
    };
    process.on('SIGINT', killAll);
    process.on('SIGTERM', killAll);

    const ctx: RunContext = {
      workerModule,
      reporterModule: resolveLiveReporter(eventsConfig, config, options, note),
      config,
      cwd,
      children,
      hooks,
      events,
      silent,
      note,
    };

    try {
      if (hooks.beforeAll) await hooks.beforeAll();

      const firstResults = await runJobs(ctx, plan.jobs, 1);
      const allResults = [...firstResults];
      const outcomes = buildOutcomes(firstResults);

      const retries = config.retries ?? 0;
      for (let attempt = 1; attempt <= retries; attempt++) {
        const failed = [...outcomes.values()].filter((o) => !o.passed);
        if (failed.length === 0) break;
        events.emit({
          type: 'retry.started',
          attempt,
          of: retries,
          specs: failed.map((o) => o.spec),
        });
        note(
          `Retry ${attempt}/${retries}: re-running ${failed.length} failed spec(s) ` +
            `on a different instance...`,
        );
        const retryJobs = buildRetryJobs(
          failed,
          config.pool ?? DEFAULT_POOL,
          plan.slots.length + allResults.length,
        );
        const retryResults = await runJobs(ctx, retryJobs, attempt + 1);
        allResults.push(...retryResults);
        applyRetryOutcomes(outcomes, retryResults, attempt);
      }

      await persistTimings(plan, firstResults, cwd, note);

      const ordered = [...outcomes.values()].sort((a, b) => (a.spec < b.spec ? -1 : 1));
      const summary = summarize(ordered, allResults);

      const written = await writeReports(summary, config.report, cwd);
      for (const file of written) note(`Report written → ${file}`);
      if (events.file) note(`Event log → ${events.file}`);

      events.emit({
        type: 'run.finished',
        failed: summary.failed,
        totalSpecs: summary.totalSpecs,
        passedSpecs: summary.passedSpecs,
        failedSpecs: summary.failedSpecs,
        retriedSpecs: summary.retriedSpecs,
        recoveredSpecs: summary.recoveredSpecs,
        totalTests: summary.totalTests,
        totalPassed: summary.totalPassed,
        totalFailed: summary.totalFailed,
        durationMs: Date.now() - startedAt,
      });

      return summary;
    } finally {
      if (hooks.afterAll) {
        try {
          await hooks.afterAll();
        } catch (err) {
          note(`⚠ afterAll hook failed: ${errMessage(err)}`, 'stderr');
        }
      }
      process.off('SIGINT', killAll);
      process.off('SIGTERM', killAll);
    }
  }
}

function runJobs(ctx: RunContext, jobs: PlannedJob[], attempt: number): Promise<WorkerResult[]> {
  return Promise.all(jobs.map((job) => runSlotWorker(ctx, job, attempt)));
}

/** Run per-worker hooks around a forked worker. A failing beforeWorker fails the slot. */
async function runSlotWorker(
  ctx: RunContext,
  job: PlannedJob,
  attempt: number,
): Promise<WorkerResult> {
  const { slot } = job;

  // Emitted before the hook so every slot has a start event, even one the hook fails.
  ctx.events.emit({
    type: 'worker.started',
    worker: slot.index,
    instance: slot.entry.name,
    specs: [...job.specs],
    baseUrl: slot.entry.env.CYPRESS_BASE_URL,
    attempt,
  });

  const result = await runHookedWorker(ctx, job);
  emitWorkerEnd(ctx.events, result);
  return result;
}

async function runHookedWorker(ctx: RunContext, job: PlannedJob): Promise<WorkerResult> {
  const { hooks } = ctx;
  const { slot } = job;

  if (hooks.beforeWorker) {
    try {
      await hooks.beforeWorker(slot.entry);
    } catch (err) {
      return errorResult(job, `beforeWorker hook failed: ${errMessage(err)}`);
    }
  }

  const result = await runWorker(ctx, job);

  if (hooks.afterWorker) {
    try {
      await hooks.afterWorker(slot.entry);
    } catch (err) {
      workerLine(ctx, slot, 'stderr', `afterWorker hook failed: ${errMessage(err)}`);
    }
  }
  return result;
}

/** Print a worker-attributed line and record it in the event log. */
function workerLine(ctx: RunContext, slot: Slot, stream: EventStream, text: string): void {
  createLogger(`${slot.entry.name}#${slot.index}`, slot.index, ctx.silent).line(text);
  ctx.events.emit({ type: 'line', worker: slot.index, stream, text });
}

/**
 * Worker stdout, with live reporter lines lifted out into structured events. A line
 * that isn't from the reporter — the overwhelming majority — passes straight through.
 */
function stdoutSink(ctx: RunContext, slot: Slot): (text: string) => void {
  return (text: string) => {
    const decoded = ctx.reporterModule ? parseReporterLine(text) : null;
    if (!decoded) {
      workerLine(ctx, slot, 'stdout', text);
      return;
    }
    // Cypress can leave a line unterminated when the reporter writes over it.
    if (decoded.before.trim().length > 0) workerLine(ctx, slot, 'stdout', decoded.before);
    emitReporterEvent(ctx, slot, decoded.payload);
  };
}

const STATE_MARK: Record<string, string> = { passed: '✓', failed: '✗', pending: '-' };

/**
 * Turn a decoded reporter payload into an event, and print a stand-in for the per-test
 * tree our reporter displaced — so live mode stays readable from a plain terminal.
 */
function emitReporterEvent(ctx: RunContext, slot: Slot, payload: ReporterPayload): void {
  const base = { worker: slot.index, instance: slot.entry.name };

  if (payload.k === 'spec.started') {
    ctx.events.emit({ type: 'spec.started', ...base, spec: payload.spec ?? '' });
    return;
  }

  ctx.events.emit({
    type: 'test.finished',
    ...base,
    spec: payload.spec,
    title: payload.title,
    titlePath: payload.titlePath,
    state: payload.state,
    durationMs: payload.durationMs,
    error: payload.error,
    location: payload.location,
  });

  const mark = STATE_MARK[payload.state] ?? '?';
  const timing = payload.durationMs > 0 ? ` (${payload.durationMs}ms)` : '';
  const detail = payload.error ? ` — ${payload.error}` : '';
  createLogger(`${slot.entry.name}#${slot.index}`, slot.index, ctx.silent).line(
    `  ${mark} ${payload.title}${timing}${detail}`,
  );
}

/** Emit each spec's result, then the worker's own close-out. */
function emitWorkerEnd(events: EventLog, result: WorkerResult): void {
  for (const sr of result.specResults) {
    events.emit({
      type: 'spec.finished',
      worker: result.slotIndex,
      instance: result.instanceName,
      spec: sr.spec,
      ok: sr.ok,
      tests: sr.tests,
      passes: sr.passes,
      failures: sr.failures,
      durationMs: sr.durationMs,
      ...(sr.screenshots?.length ? { screenshots: sr.screenshots } : {}),
    });
  }
  events.emit({
    type: 'worker.finished',
    worker: result.slotIndex,
    instance: result.instanceName,
    status: result.status,
    totalTests: result.totalTests,
    totalPassed: result.totalPassed,
    totalFailed: result.totalFailed,
    failedSpecs: [...result.failedSpecs],
    durationMs: result.durationMs,
    message: result.message,
  });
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

function runWorker(ctx: RunContext, { slot, specs }: PlannedJob): Promise<WorkerResult> {
  const job: WorkerJob = {
    slotIndex: slot.index,
    instanceName: slot.entry.name,
    specs,
    cypress: ctx.config.cypress,
    reporter: ctx.reporterModule,
  };
  const env = { ...process.env, ...slot.entry.env };

  return new Promise<WorkerResult>((resolve) => {
    const child = fork(ctx.workerModule, [], {
      cwd: ctx.cwd,
      env,
      stdio: ['inherit', 'pipe', 'pipe', 'ipc'],
    });
    ctx.children.add(child);
    // Kept apart so a consumer can distinguish real stderr from ordinary progress.
    pipeLines(child.stdout, stdoutSink(ctx, slot));
    pipeLines(child.stderr, (text) => workerLine(ctx, slot, 'stderr', text));

    let result: WorkerResult | undefined;
    child.on('message', (msg) => {
      result = msg as WorkerResult;
    });
    child.on('error', (err) => {
      workerLine(ctx, slot, 'stderr', `worker process error: ${err.message}`);
    });
    child.on('exit', (code) => {
      ctx.children.delete(child);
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
async function persistTimings(
  plan: RunPlan,
  results: WorkerResult[],
  cwd: string,
  note: RunContext['note'],
): Promise<void> {
  const specResults = results.flatMap((r) => r.specResults);
  if (specResults.length === 0) return;
  const { merged, changed } = mergeTimings(plan.timings, specResults, timingsThreshold());
  if (!changed) return;
  try {
    await saveTimings(plan.timingsFile, cwd, merged);
    note(`Updated spec timings → ${plan.timingsFile}`);
  } catch (err) {
    note(`⚠ Could not write timings file: ${errMessage(err)}`, 'stderr');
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
