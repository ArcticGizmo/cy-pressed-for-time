'use strict';

/**
 * Mocha reporter that streams per-test results out of Cypress as they happen.
 *
 * The Cypress Module API resolves once per worker bucket, so `cypress.run()` can only
 * tell us how each spec went *after* every spec in the bucket has finished. This
 * reporter closes that gap: Cypress loads it inside its own process, and anything it
 * writes to stdout surfaces on the stdout of the Node process that called
 * `cypress.run()` — which the orchestrator is already piping and reading line by line.
 * So each line here becomes a structured event with no extra plumbing.
 *
 * Lines are prefixed with a sentinel the orchestrator matches on; everything else on
 * the worker's stdout is passed through as ordinary output. Keep this file plain CJS
 * with no imports: Cypress `require()`s it directly, and a reporter that throws takes
 * the whole run down with it, so every callback is defensive.
 *
 * Cypress instantiates one reporter per spec, and the root suite carries the spec's
 * path — that's where spec attribution comes from. Individual tests report `file` as
 * null, so don't reach for it.
 */

/** Must stay in sync with `REPORTER_PREFIX` in `events.ts`. */
const PREFIX = '##cpr:v1 ';

function write(payload) {
  try {
    process.stdout.write(PREFIX + JSON.stringify(payload) + '\n');
  } catch {
    // Reporting must never break the run.
  }
}

function titleOf(test) {
  try {
    if (test && typeof test.fullTitle === 'function') return test.fullTitle();
    return String((test && test.title) || '');
  } catch {
    return '';
  }
}

/** Cypress reports spec paths with the platform separator; the runner speaks POSIX. */
function toPosix(file) {
  return typeof file === 'string' ? file.split('\\').join('/') : null;
}

function PoolRunnerReporter(runner) {
  let spec = null;

  runner.on('start', () => {
    spec = toPosix(runner.suite && runner.suite.file);
    write({ k: 'spec.started', spec });
  });

  runner.on('pass', (test) => {
    write({
      k: 'test',
      spec,
      title: titleOf(test),
      state: 'passed',
      durationMs: (test && test.duration) || 0,
    });
  });

  runner.on('fail', (test, err) => {
    write({
      k: 'test',
      spec,
      title: titleOf(test),
      state: 'failed',
      durationMs: (test && test.duration) || 0,
      // First line only — the full stack is already in the worker's raw output.
      error: err && err.message ? String(err.message).split('\n')[0] : 'failed',
    });
  });

  runner.on('pending', (test) => {
    write({ k: 'test', spec, title: titleOf(test), state: 'pending', durationMs: 0 });
  });
}

module.exports = PoolRunnerReporter;
module.exports.PREFIX = PREFIX;
