# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and the project adheres to
[Semantic Versioning](https://semver.org/).

## [0.4.0] — 2026-07-31

### Added

- **Optional config file.** Running with no `cypress-pool-runner.config.*` on disk (and
  no `--config`) now falls back to defaults instead of erroring, so anyone who just wants
  the parallelism can run `cypress-pool-runner run` with CLI flags alone. `concurrency`
  defaults to one worker per available CPU and `specs` to Cypress's default e2e glob
  (`cypress/e2e/**/*.cy.{js,jsx,ts,tsx}`). Passing an explicit `--config` path that does
  not exist is still an error.

## [0.3.0] — 2026-07-31

### Added

- **Optional `pool`.** Omitting `pool` now falls back to a single `default` instance
  with no env overrides, so a plain suite runs in parallel across `concurrency` slots
  without defining any environment profiles — the parallelism alone is a speed-up. An
  explicitly empty `pool: []` is treated the same as omitting it (falls back to the
  `default` instance) rather than being rejected.

## [0.2.0] — 2026-07-30

### Added

- **NDJSON event stream** — every line of worker output tagged with its slot, plus
  lifecycle events (`run.started`, `worker.started`, `line`, `spec.finished`,
  `worker.finished`, `retry.started`, `run.finished`, `run.failed`), written to a
  per-run log or streamed on stdout. Event types are exported from the package root;
  the protocol is documented in [`docs/events.md`](./docs/events.md).
- **Screenshot paths on `spec.finished`** — the absolute paths Cypress captured, as Cypress
  resolved them, so a consumer never has to guess a project's `screenshotsFolder` or reconstruct
  Cypress' screenshot filename scheme.
- **Live per-test events** (`events.live` / `--events-live`) — a mocha reporter loaded
  inside Cypress emits `spec.started` and `test.finished` as work happens, instead of
  only at worker exit. Stands down with a warning if `cypress.reporter` is already set.
  Each test carries `titlePath` (the suite/test titles unflattened, which a joined title
  cannot express) and, for failures, `location` — the file, line and column of the failing
  statement from Cypress' own code frame, so a consumer never has to infer it by reading
  the spec.
- **CLI event-log flags** — `--events`, `--events-dir`, `--events-file`,
  `--events-stdout`, and `--events-live` on `cypress-pool-runner run`.

### Fixed

- **Spec paths from Cypress are normalized to POSIX.** On Windows the Module API reports
  `cypress\e2e\a.cy.ts`, while specs are identified everywhere else by the forward-slash
  path the glob produced. The timings file was therefore written with keys that could
  never be looked up, silently disabling timings-based distribution on Windows — every
  spec fell back to the unknown-spec average. Report rows and event correlation were
  affected the same way.

## [0.1.0] — 2026-07-29

Initial release.

### Added

- **Weighted allocation** of parallel worker slots across a pool of environment
  profiles, with optional per-instance `maxConcurrency` caps. Sharing a single
  instance across many workers is fully supported.
- **Per-instance environment injection** — each worker runs with its instance's
  `env` map; `CYPRESS_`-prefixed variables surface to tests automatically.
- **Timings-based distribution** — longest-processing-time bin-packing using
  persisted spec durations, with a drift threshold to avoid file churn and a
  round-robin fallback on the first run.
- **Retry on a different instance** — failed specs re-run up to `retries` times,
  preferring an instance other than the one they failed on.
- **Lifecycle hooks** — `beforeAll`, `afterAll`, `beforeWorker`, `afterWorker`,
  run in the orchestrator's Node context for tenant seed/reset.
- **Reports** — JSON summary and JUnit XML output.
- **CLI** — `cypress-pool-runner run` with `--concurrency`, `--spec`, `--pool`,
  `--config`, `--retries`, `--report-json`, `--report-junit`, and `--dry-run`.

### Notes

- Dev-only `esbuild` advisories (dev-server file read/SSRF) are present via the
  build/test toolchain. They do not apply — the esbuild dev server is never run —
  and the only upstream fix is a breaking major. Production dependencies report
  zero vulnerabilities.
