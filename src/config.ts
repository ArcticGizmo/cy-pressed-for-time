import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { createJiti } from 'jiti';
import { z } from 'zod';
import type { EventsOption, PoolEntry, PoolRunnerConfig } from './types';

/**
 * Fallback pool used when a config declares none: a single instance with no env
 * overrides. Workers inherit the ambient environment, so a plain suite parallelizes
 * across `concurrency` slots without defining any environment profiles.
 */
export const DEFAULT_POOL: PoolEntry[] = [{ name: 'default', env: {} }];

/**
 * Default spec glob when none is configured. Matches Cypress's own default e2e pattern,
 * so a config-less run discovers the same specs `cypress run` would.
 */
export const DEFAULT_SPECS = 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}';

/** Default parallel worker slots when none is configured: one per available CPU. */
export const defaultConcurrency = (): number => Math.max(1, availableParallelism());

const CONFIG_FILENAMES = [
  'cypress-pool-runner.config.ts',
  'cypress-pool-runner.config.mts',
  'cypress-pool-runner.config.cts',
  'cypress-pool-runner.config.js',
  'cypress-pool-runner.config.mjs',
  'cypress-pool-runner.config.cjs',
];

const poolEntrySchema = z.object({
  name: z.string().min(1),
  weight: z.number().nonnegative().optional(),
  maxConcurrency: z.number().int().positive().optional(),
  env: z.record(z.string()),
});

const configSchema = z.object({
  concurrency: z.number().int().positive().default(defaultConcurrency),
  specs: z
    .union([z.string().min(1), z.array(z.string().min(1)).nonempty()])
    .default(DEFAULT_SPECS),
  // An explicitly empty pool is treated the same as omitting it: fall back to
  // DEFAULT_POOL rather than rejecting. `.default()` only fires on `undefined`, so
  // preprocess maps `[]` to `undefined` before the array validation runs.
  pool: z.preprocess(
    (value) => (Array.isArray(value) && value.length === 0 ? undefined : value),
    z
      .array(poolEntrySchema)
      .nonempty()
      .default(DEFAULT_POOL as [PoolEntry, ...PoolEntry[]]),
  ),
  retries: z.number().int().nonnegative().optional(),
  timingsFile: z.string().optional(),
  cypress: z.record(z.unknown()).optional(),
  hooks: z.unknown().optional(),
  report: z
    .object({
      json: z.string().optional(),
      junit: z.string().optional(),
    })
    .optional(),
  events: z
    .union([
      z.boolean(),
      z.object({
        dir: z.string().optional(),
        file: z.string().optional(),
        stdout: z.boolean().optional(),
        live: z.boolean().optional(),
      }),
    ])
    .optional(),
});

/** Validate an arbitrary value as a PoolRunnerConfig, throwing a readable error. */
export function validateConfig(raw: unknown, source?: string): PoolRunnerConfig {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    throw new Error(
      `Invalid configuration${source ? ` in ${source}` : ''}:\n${lines.join('\n')}`,
    );
  }
  return parsed.data as PoolRunnerConfig;
}

function findConfigFile(cwd: string): string | undefined {
  for (const name of CONFIG_FILENAMES) {
    const candidate = resolve(cwd, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export interface LoadConfigOptions {
  cwd?: string;
  /** Explicit config path (relative paths resolve against `cwd`). */
  configPath?: string;
}

/**
 * Locate, import (via jiti, so TS/ESM/CJS all work) and validate the config.
 */
export async function loadConfig(options: LoadConfigOptions = {}): Promise<PoolRunnerConfig> {
  const cwd = options.cwd ?? process.cwd();
  const file = options.configPath
    ? isAbsolute(options.configPath)
      ? options.configPath
      : resolve(cwd, options.configPath)
    : findConfigFile(cwd);

  if (!file) {
    // The config file is optional. With nothing on disk and no explicit --config,
    // fall back to defaults: schema defaults supply concurrency/specs/pool, so a bare
    // `run` (or CLI flags alone) still works for anyone who just wants the parallelism.
    return validateConfig({});
  }
  if (!existsSync(file)) {
    throw new Error(`Config file not found: ${file}`);
  }

  const jiti = createJiti(import.meta.url);
  const loaded = (await jiti.import(file, { default: true })) as unknown;
  return validateConfig(loaded, file);
}

export interface CliOverrides {
  concurrency?: number;
  spec?: string;
  retries?: number;
  reportJson?: string;
  reportJunit?: string;
  events?: boolean;
  eventsDir?: string;
  eventsFile?: string;
  eventsStdout?: boolean;
  eventsLive?: boolean;
}

/**
 * Merge the event-log flags over whatever the config file declared. Any one of the
 * flags turns the log on, so `--events-file x` alone is enough.
 */
function mergeEvents(
  current: EventsOption | undefined,
  overrides: CliOverrides,
): EventsOption | undefined {
  const asked =
    overrides.events === true ||
    overrides.eventsStdout === true ||
    overrides.eventsLive === true ||
    overrides.eventsDir !== undefined ||
    overrides.eventsFile !== undefined;
  if (!asked) return current;

  return {
    ...(typeof current === 'object' ? current : {}),
    ...(overrides.eventsDir !== undefined ? { dir: overrides.eventsDir } : {}),
    ...(overrides.eventsFile !== undefined ? { file: overrides.eventsFile } : {}),
    ...(overrides.eventsStdout === true ? { stdout: true } : {}),
    ...(overrides.eventsLive === true ? { live: true } : {}),
  };
}

/** Apply CLI flag overrides on top of a loaded config. */
export function applyOverrides(config: PoolRunnerConfig, overrides: CliOverrides): PoolRunnerConfig {
  const report = { ...config.report };
  if (overrides.reportJson !== undefined) report.json = overrides.reportJson;
  if (overrides.reportJunit !== undefined) report.junit = overrides.reportJunit;

  return {
    ...config,
    concurrency: overrides.concurrency ?? config.concurrency,
    specs: overrides.spec ?? config.specs,
    retries: overrides.retries ?? config.retries,
    report: report.json || report.junit ? report : config.report,
    events: mergeEvents(config.events, overrides),
  };
}
