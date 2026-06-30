// Stand-in for the real fork worker, used by the orchestrator integration test.
// It proves env injection (reads CYPRESS_* from its own process.env), the IPC
// job contract, and result aggregation — without launching a real browser.
process.on('message', (job) => {
  const baseUrl = process.env.CYPRESS_BASE_URL;
  const fail = process.env.CYPRESS_FORCE_FAIL === '1';

  const specResults = job.specs.map((spec) => ({ spec, passed: !fail, durationMs: 5 }));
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
