import type { PoolRunnerConfig } from './types';

export type {
  PoolRunnerConfig,
  PoolEntry,
  PoolRunnerHooks,
  CypressPassthrough,
  EventsConfig,
  EventsOption,
} from './types';

/**
 * The NDJSON event protocol, for anything consuming a run's event log — a live viewer,
 * a post-run analysis script, or a codegen target for another language.
 */
export type {
  RunEvent,
  RunEventBody,
  EventStream,
  RunStartedEvent,
  WorkerStartedEvent,
  LineEvent,
  SpecStartedEvent,
  TestFinishedEvent,
  TestLocation,
  SpecFinishedEvent,
  WorkerFinishedEvent,
  RetryStartedEvent,
  RunFinishedEvent,
  RunFailedEvent,
} from './events';
export { EVENTS_PROTOCOL, DEFAULT_EVENTS_DIR } from './events';

/**
 * Identity helper that gives editors full type-checking and autocomplete for a
 * `cypress-pool-runner.config.ts` file.
 *
 * `pool` is optional — omit it to run a plain suite in parallel across `concurrency`
 * slots, all sharing the ambient environment.
 *
 * @example
 * import { defineConfig } from 'cypress-pool-runner';
 * // Just parallelize — no pool needed:
 * export default defineConfig({ concurrency: 4, specs: 'cypress/e2e/**' });
 * // Or split traffic across environment profiles:
 * export default defineConfig({ concurrency: 4, specs: 'cypress/e2e/**', pool: [...] });
 */
export function defineConfig(config: PoolRunnerConfig): PoolRunnerConfig {
  return config;
}
