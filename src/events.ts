import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { EventsConfig, EventsOption } from './types';

/** Per-run NDJSON logs land here when events are enabled without an explicit path. */
export const DEFAULT_EVENTS_DIR = '.cypress-pool-runner/runs';

/**
 * Event protocol version, carried on `run.started`. Bump on any breaking change to
 * the event shapes so a consumer can refuse a stream it doesn't understand.
 */
export const EVENTS_PROTOCOL = 1;

/** Which of a worker's two output streams a line arrived on. */
export type EventStream = 'stdout' | 'stderr';

/**
 * Sentinel the live reporter prefixes its stdout lines with. Must stay in sync with
 * `PREFIX` in `reporter.cjs` — `events.test.ts` asserts the two agree.
 */
export const REPORTER_PREFIX = '##cpr:v1 ';

/** The wire format `reporter.cjs` writes; decoded by {@link parseReporterLine}. */
export type ReporterPayload =
  | { k: 'spec.started'; spec: string | null }
  | {
      k: 'test';
      spec: string | null;
      title: string;
      titlePath?: string[];
      state: 'passed' | 'failed' | 'pending';
      durationMs: number;
      error?: string;
      location?: TestLocation;
    };

/**
 * Decode a line of worker stdout the live reporter wrote, or null when it isn't one.
 *
 * `before` carries any ordinary output that preceded the sentinel on the same line:
 * Cypress can leave a line unterminated when the reporter writes, so the two collide.
 * Callers should emit that text as normal output rather than dropping it.
 */
export function parseReporterLine(
  text: string,
): { before: string; payload: ReporterPayload } | null {
  const at = text.indexOf(REPORTER_PREFIX);
  if (at < 0) return null;
  try {
    const payload = JSON.parse(text.slice(at + REPORTER_PREFIX.length)) as ReporterPayload;
    if (payload?.k !== 'spec.started' && payload?.k !== 'test') return null;
    return { before: text.slice(0, at), payload };
  } catch {
    return null;
  }
}

/**
 * Always the first event. Everything a consumer needs to lay out its UI before any
 * work starts: how many workers exist and which instances they target.
 */
export interface RunStartedEvent {
  type: 'run.started';
  protocol: number;
  /** Directory the run was launched from. */
  cwd: string;
  concurrency: number;
  /** Specs discovered by the glob (may exceed the number actually bucketed). */
  totalSpecs: number;
  /** Worker slots that received at least one spec. */
  workers: number;
  /** Distinct instance names in play, in slot order. */
  instances: string[];
  /** False on a first run, where distribution falls back to round-robin. */
  usedTimings: boolean;
}

/** A worker slot is about to start. Emitted before `beforeWorker` runs. */
export interface WorkerStartedEvent {
  type: 'worker.started';
  worker: number;
  instance: string;
  specs: string[];
  baseUrl?: string;
  /** 1 on the first pass; 2+ for a retry worker. */
  attempt: number;
}

/**
 * One line of output. `worker` is the slot index, or `null` for orchestrator-level
 * output that belongs to no worker — the "outside the runner scope" region.
 */
export interface LineEvent {
  type: 'line';
  worker: number | null;
  stream: EventStream;
  text: string;
}

/**
 * A spec has begun running. Live, but only emitted when the live reporter is enabled
 * (`events.live`) — without it the first structured news of a spec is `spec.finished`.
 */
export interface SpecStartedEvent {
  type: 'spec.started';
  worker: number;
  instance: string;
  spec: string;
}

/** Where a failure happened, as Cypress reported it — not inferred by reading the spec. */
export interface TestLocation {
  /** Spec-relative and POSIX, so it matches the `spec` field. */
  file: string;
  /** 1-based line of the failing statement — not of the `it(...)` declaration. */
  line: number;
  column?: number;
}

/**
 * One test's result, as it happens. Only emitted when the live reporter is enabled.
 * `spec` is null in the rare case Cypress reported no file for the running suite.
 */
export interface TestFinishedEvent {
  type: 'test.finished';
  worker: number;
  instance: string;
  spec: string | null;
  /** Full mocha title, including parent `describe` blocks. */
  title: string;
  /**
   * The suite titles and the test title, unflattened. `title` is these joined with spaces, and the
   * boundaries cannot be recovered from it — so anything needing the structure wants this.
   * Absent only if mocha did not supply it.
   */
  titlePath?: string[];
  state: 'passed' | 'failed' | 'pending';
  durationMs: number;
  /** First line of the assertion error, for failures. */
  error?: string;
  /**
   * Where the failure occurred, from Cypress' own code frame. Present for failures that carry one;
   * absent for passes, and for failures with no usable frame.
   */
  location?: TestLocation;
}

/**
 * A spec's result. Note these arrive in a burst when the worker finishes, not as each
 * spec completes: the Cypress Module API resolves once for the whole bucket, so
 * authoritative per-spec data isn't available until then. Enable `events.live` for
 * `spec.started`/`test.finished` as work happens.
 */
export interface SpecFinishedEvent {
  type: 'spec.finished';
  worker: number;
  instance: string;
  spec: string;
  ok: boolean;
  tests: number;
  passes: number;
  failures: number;
  durationMs: number;
  /**
   * Absolute paths of the screenshots Cypress captured for this spec, as Cypress resolved
   * them. Present so a viewer can show a failure's screenshot without knowing the project's
   * `screenshotsFolder`. Omitted when the spec produced none.
   */
  screenshots?: string[];
}

/** A worker slot has exited. `error` means Cypress could not run at all. */
export interface WorkerFinishedEvent {
  type: 'worker.finished';
  worker: number;
  instance: string;
  status: 'passed' | 'failed' | 'error';
  totalTests: number;
  totalPassed: number;
  totalFailed: number;
  failedSpecs: string[];
  durationMs: number;
  message?: string;
}

/** A retry pass is starting. The specs listed will re-run on a different instance. */
export interface RetryStartedEvent {
  type: 'retry.started';
  attempt: number;
  of: number;
  specs: string[];
}

/** Final totals. Always the last event of a successful run. */
export interface RunFinishedEvent {
  type: 'run.finished';
  failed: boolean;
  totalSpecs: number;
  passedSpecs: number;
  failedSpecs: number;
  retriedSpecs: number;
  recoveredSpecs: number;
  totalTests: number;
  totalPassed: number;
  totalFailed: number;
  durationMs: number;
}

/** The run aborted before producing a summary (bad config, failed `beforeAll`, …). */
export interface RunFailedEvent {
  type: 'run.failed';
  message: string;
  durationMs: number;
}

/** An event as authored by the orchestrator, before envelope fields are added. */
export type RunEventBody =
  | RunStartedEvent
  | WorkerStartedEvent
  | LineEvent
  | SpecStartedEvent
  | TestFinishedEvent
  | SpecFinishedEvent
  | WorkerFinishedEvent
  | RetryStartedEvent
  | RunFinishedEvent
  | RunFailedEvent;

/**
 * An event as written to the stream. `seq` is 1-based and gaplessly monotonic, giving
 * consumers a stable total order across interleaved workers and a resume cursor.
 */
export type RunEvent = RunEventBody & {
  seq: number;
  /** Emission time, epoch milliseconds. */
  t: number;
  runId: string;
};

export interface EventLog {
  readonly runId: string;
  /** Absolute path of the NDJSON file, when one is being written. */
  readonly file?: string;
  /** False when no sink is configured and every `emit` is a no-op. */
  readonly enabled: boolean;
  emit(body: RunEventBody): void;
  /** Flush and close every sink. Safe to call on a disabled log. */
  close(): Promise<void>;
}

interface Sink {
  write(line: string): void;
  close(): Promise<void>;
}

/**
 * A run identifier that is filename-safe on Windows and sorts chronologically as a
 * string, so a runs directory lists in order. The random suffix keeps two runs started
 * in the same millisecond apart.
 */
export function newRunId(now: Date = new Date()): string {
  return `${now.toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
}

/** Normalize the `events` config sugar (`true`) into its object form. */
export function normalizeEvents(value: EventsOption | undefined): EventsConfig | undefined {
  if (value === undefined || value === false) return undefined;
  if (value === true) return {};
  return value;
}

/**
 * Where the NDJSON file goes, or undefined for a stdout-only log. An explicit `file`
 * wins over `dir`; asking only for `stdout` deliberately writes no file.
 */
export function resolveEventsFile(
  events: EventsConfig,
  cwd: string,
  runId: string,
): string | undefined {
  if (events.file) return isAbsolute(events.file) ? events.file : resolve(cwd, events.file);
  if (events.dir) return resolve(cwd, events.dir, `${runId}.ndjson`);
  if (events.stdout) return undefined;
  return resolve(cwd, DEFAULT_EVENTS_DIR, `${runId}.ndjson`);
}

function disabledLog(runId: string): EventLog {
  return {
    runId,
    enabled: false,
    emit: () => {},
    close: () => Promise.resolve(),
  };
}

/**
 * NDJSON sink. Writes are fire-and-forget and ordered (Node's write stream preserves
 * order and buffers internally); the first error disables the sink for the rest of the
 * run rather than taking the test run down with it.
 *
 * The file is truncated, not appended: one file is one run. `seq` restarts at 1 every
 * run, so appending a second run to the same path — which `--events-file` invites, as it
 * names a fixed path — would leave duplicate sequence numbers and two `run.started`
 * events in one stream, breaking the ordering guarantee consumers rely on.
 */
async function fileSink(path: string): Promise<Sink | undefined> {
  try {
    await mkdir(dirname(path), { recursive: true });
  } catch (err) {
    console.warn(`⚠ Could not create event log directory: ${message(err)}`);
    return undefined;
  }

  const stream = createWriteStream(path, { flags: 'w' });
  let broken = false;
  stream.on('error', (err: Error) => {
    if (broken) return;
    broken = true;
    console.warn(`⚠ Event log write failed (${path}): ${err.message}`);
  });

  return {
    write: (line) => {
      if (!broken) stream.write(line);
    },
    close: () =>
      new Promise<void>((res) => {
        if (broken) return res();
        // Settle on whichever comes first so an error mid-flush can't hang the run.
        let done = false;
        const finish = (): void => {
          if (!done) {
            done = true;
            res();
          }
        };
        stream.once('error', finish);
        stream.end(finish);
      }),
  };
}

/**
 * NDJSON on stdout, for a parent process reading the child's pipe. The CLI suppresses
 * human-readable output in this mode so stdout carries nothing but events. No explicit
 * flush on close: the process exits naturally (via `exitCode`, never `process.exit`),
 * so Node drains the pipe first.
 */
function stdoutSink(): Sink {
  return {
    write: (line) => {
      process.stdout.write(line);
    },
    close: () => Promise.resolve(),
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Build the event log for a run. Returns a no-op log when events are not configured,
 * so call sites can emit unconditionally.
 */
export async function createEventLog(
  events: EventsConfig | undefined,
  cwd: string,
  runId: string = newRunId(),
): Promise<EventLog> {
  if (!events) return disabledLog(runId);

  const path = resolveEventsFile(events, cwd, runId);
  const sinks: Sink[] = [];
  if (path) {
    const sink = await fileSink(path);
    if (sink) sinks.push(sink);
  }
  if (events.stdout) sinks.push(stdoutSink());
  if (sinks.length === 0) return disabledLog(runId);

  let seq = 0;
  return {
    runId,
    file: path,
    enabled: true,
    emit: (body) => {
      // Best-effort: a log that can't serialize must never fail the test run.
      let line: string;
      try {
        line = `${JSON.stringify({ seq: seq + 1, t: Date.now(), runId, ...body })}\n`;
      } catch {
        return;
      }
      seq += 1;
      for (const sink of sinks) sink.write(line);
    },
    close: async () => {
      for (const sink of sinks) await sink.close();
    },
  };
}
