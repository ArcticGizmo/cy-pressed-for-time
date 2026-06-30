/**
 * A single environment profile in the pool. Its `env` map is injected into the
 * worker process that targets it; `CYPRESS_`-prefixed keys are surfaced to tests
 * automatically via `Cypress.env()`.
 */
export interface PoolEntry {
  /** Human-friendly identifier, used in logs and reports. */
  name: string;
  /**
   * Relative share of the parallel worker slots. Defaults to 1.
   * An entry with weight 3 receives 3x the slots of a weight-1 entry.
   */
  weight?: number;
  /**
   * Optional cap on how many worker slots may target this instance at once.
   * Omit for unrestricted sharing.
   */
  maxConcurrency?: number;
  /** Environment variables injected into workers bound to this instance. */
  env: Record<string, string>;
}

/** Options forwarded to the Cypress Module API (`cypress.run`). */
export interface CypressPassthrough {
  browser?: string;
  headed?: boolean;
  configFile?: string;
  /** Any other `cypress.run()` option not modelled above. */
  [key: string]: unknown;
}

/** Lifecycle hooks (reserved for Phase 3; not yet invoked). */
export interface PoolRunnerHooks {
  beforeAll?: () => void | Promise<void>;
  afterAll?: () => void | Promise<void>;
  beforeWorker?: (entry: PoolEntry) => void | Promise<void>;
  afterWorker?: (entry: PoolEntry) => void | Promise<void>;
}

export interface PoolRunnerConfig {
  /** Total number of parallel worker slots. */
  concurrency: number;
  /** Spec glob, or array of globs, passed to discovery. */
  specs: string | string[];
  /** The pool of environment profiles to distribute work across. */
  pool: PoolEntry[];
  /** Times a failed spec is retried (on a different instance). Defaults to 0. */
  retries?: number;
  /** Where per-spec timing data is persisted for balanced distribution. */
  timingsFile?: string;
  /** Options forwarded to `cypress.run()`. */
  cypress?: CypressPassthrough;
  /** Lifecycle hooks (Phase 3). */
  hooks?: PoolRunnerHooks;
}

// ---------------------------------------------------------------------------
// Internal runtime types (not part of the documented config surface).
// ---------------------------------------------------------------------------

/** One parallel worker slot, bound to a pool entry. */
export interface Slot {
  /** Zero-based slot index, stable for the run. */
  index: number;
  /** The pool entry this slot's worker targets. */
  entry: PoolEntry;
}

/** The unit of work sent to a worker process over IPC. */
export interface WorkerJob {
  slotIndex: number;
  instanceName: string;
  specs: string[];
  cypress?: CypressPassthrough;
}

/** Per-spec outcome, used for reporting and (Phase 2) timings. */
export interface SpecResult {
  spec: string;
  passed: boolean;
  durationMs: number;
}

/** Normalized result returned by a worker over IPC. */
export interface WorkerResult {
  slotIndex: number;
  instanceName: string;
  /** `passed`/`failed` = Cypress ran; `error` = it could not run. */
  status: 'passed' | 'failed' | 'error';
  totalTests: number;
  totalPassed: number;
  totalFailed: number;
  failedSpecs: string[];
  specResults: SpecResult[];
  durationMs: number;
  message?: string;
  /** Observed `CYPRESS_BASE_URL` for the slot, for diagnostics. */
  baseUrl?: string;
}
