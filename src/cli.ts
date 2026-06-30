import { Command } from 'commander';

const program = new Command();

program
  .name('cypress-pool-runner')
  .description('Run Cypress specs in parallel across a pool of environment profiles.')
  .version('0.0.0');

program
  .command('run')
  .description('Run the suite across the configured pool')
  .option('-c, --concurrency <n>', 'total parallel worker slots', (v) => Number.parseInt(v, 10))
  .option('-s, --spec <glob>', 'spec glob (overrides config)')
  .option('-p, --pool <file>', 'pool JSON file (overrides config pool)')
  .option('--config <file>', 'path to config file')
  .option('--dry-run', 'print allocation and spec buckets without running anything')
  .action(() => {
    console.error('`run` is not implemented yet — landing in Phase 1.');
    process.exitCode = 1;
  });

program.parseAsync().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
