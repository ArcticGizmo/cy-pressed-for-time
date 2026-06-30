import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Command } from 'commander';
import pkg from '../package.json';
import { applyOverrides, loadConfig, validateConfig } from './config';
import { buildPlan, runPool } from './orchestrator';
import { printSummary } from './report';
import type { PoolRunnerConfig } from './types';

interface RunFlags {
  concurrency?: number;
  spec?: string;
  pool?: string;
  config?: string;
  retries?: number;
  reportJson?: string;
  reportJunit?: string;
  dryRun?: boolean;
}

async function resolveConfig(flags: RunFlags): Promise<PoolRunnerConfig> {
  let config = await loadConfig({ configPath: flags.config });

  if (flags.pool) {
    const raw = await readFile(resolve(process.cwd(), flags.pool), 'utf8');
    const pool = JSON.parse(raw) as unknown;
    config = validateConfig({ ...config, pool }, flags.pool);
  }

  return applyOverrides(config, {
    concurrency: flags.concurrency,
    spec: flags.spec,
    retries: flags.retries,
    reportJson: flags.reportJson,
    reportJunit: flags.reportJunit,
  });
}

function printPlan(config: PoolRunnerConfig, cwd: string): Promise<void> {
  return buildPlan(config, cwd).then((plan) => {
    for (const warning of plan.warnings) console.warn(`⚠ ${warning}`);
    console.log(
      `Plan: ${plan.specs.length} spec(s) → ${plan.jobs.length} worker(s) ` +
        `(concurrency ${config.concurrency}, ` +
        `${plan.usedTimings ? 'timings-balanced' : 'round-robin'}).\n`,
    );
    for (const job of plan.jobs) {
      console.log(`  ${job.slot.entry.name}#${job.slot.index}  (${job.specs.length} spec(s))`);
      for (const spec of job.specs) console.log(`      ${spec}`);
    }
  });
}

const program = new Command();

program
  .name('cypress-pool-runner')
  .description('Run Cypress specs in parallel across a pool of environment profiles.')
  .version(pkg.version);

program
  .command('run')
  .description('Run the suite across the configured pool')
  .option('-c, --concurrency <n>', 'total parallel worker slots', (v) => Number.parseInt(v, 10))
  .option('-s, --spec <glob>', 'spec glob (overrides config)')
  .option('-p, --pool <file>', 'pool JSON file (overrides config pool)')
  .option('--config <file>', 'path to config file')
  .option('--retries <n>', 'retry failed specs N times on a different instance', (v) =>
    Number.parseInt(v, 10),
  )
  .option('--report-json <file>', 'write a JSON summary report to this path')
  .option('--report-junit <file>', 'write a JUnit XML report to this path')
  .option('--dry-run', 'print allocation and spec buckets without running anything')
  .action(async (flags: RunFlags) => {
    try {
      const config = await resolveConfig(flags);
      if (flags.dryRun) {
        await printPlan(config, process.cwd());
        return;
      }
      const summary = await runPool(config);
      printSummary(summary);
      process.exitCode = summary.failed ? 1 : 0;
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    }
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
