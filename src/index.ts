import type { PoolRunnerConfig } from './types';

export type {
  PoolRunnerConfig,
  PoolEntry,
  PoolRunnerHooks,
  CypressPassthrough,
} from './types';

/**
 * Identity helper that gives editors full type-checking and autocomplete for a
 * `cypress-pool-runner.config.ts` file.
 *
 * @example
 * import { defineConfig } from 'cypress-pool-runner';
 * export default defineConfig({ concurrency: 4, specs: 'cypress/e2e/**', pool: [...] });
 */
export function defineConfig(config: PoolRunnerConfig): PoolRunnerConfig {
  return config;
}
