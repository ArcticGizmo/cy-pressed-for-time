// Stand-in for the real fork worker, used by the orchestrator integration test.
// It proves env injection (reads CYPRESS_* from its own process.env), the IPC
// job contract, and result aggregation — without launching a real browser.
process.on('message', (job) => {
  const baseUrl = process.env.CYPRESS_BASE_URL;
  const fail = process.env.CYPRESS_FORCE_FAIL === '1';

  // Stand in for the live mocha reporter when the orchestrator asked for one, so the
  // stdout-decoding path is exercised without launching real Cypress. Prefix must match
  // REPORTER_PREFIX in src/events.ts.
  if (job.reporter) {
    for (const spec of job.specs) {
      process.stdout.write(`##cpr:v1 ${JSON.stringify({ k: 'spec.started', spec })}\n`);
      process.stdout.write(
        `##cpr:v1 ${JSON.stringify({
          k: 'test',
          spec,
          title: `${spec} works`,
          titlePath: [spec, 'works'],
          state: fail ? 'failed' : 'passed',
          durationMs: 3,
          ...(fail
            ? {
                error: 'expected 1 to equal 2',
                location: { file: spec, line: 7, column: 42 },
              }
            : {}),
        })}\n`,
      );
    }
  }

  const specResults = job.specs.map((spec) => ({
    spec,
    ok: !fail,
    tests: 1,
    passes: fail ? 0 : 1,
    failures: fail ? 1 : 0,
    durationMs: 5,
  }));
  const totalFailed = fail ? specResults.length : 0;

  process.send(
    {
      slotIndex: job.slotIndex,
      instanceName: job.instanceName,
      status: totalFailed > 0 ? 'failed' : 'passed',
      totalTests: specResults.length,
      totalPassed: fail ? 0 : specResults.length,
      totalFailed,
      failedSpecs: fail ? job.specs : [],
      specResults,
      durationMs: 5,
      baseUrl,
    },
    () => process.exit(0),
  );
});
