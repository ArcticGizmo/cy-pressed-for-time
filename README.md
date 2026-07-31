# cypress-pool-runner

Run your Cypress suite in parallel across a **pool of environment profiles** — and
divide traffic across them however you like. Each parallel worker is bound to an entry
from the pool and runs with that entry's environment variables injected, so tests
transparently hit different tenants/instances. Sharing a single instance across many
workers is fully supported; you control the split with per-instance **weights**.

> Built for teams running Cypress **locally** or on a **single CI runner** (e.g. GitHub
> Actions) without Cypress Cloud. Cross-machine distribution is out of scope — see
> [`cypress-split`](https://github.com/bahmutov/cypress-split) for that.

## Why

Cypress's open-source runner executes specs serially against one environment. If your
specs contend over shared data in a single tenant, you can't safely parallelize. This
tool runs many workers at once, each pinned to its own environment profile from a pool,
so the parallelism is both **fast** (specs spread across workers) and **safe** (workers
target different instances). You decide the traffic split with weights — including
pointing several workers at one shared instance.

## Install

Not on npm yet — install straight from GitHub:

```bash
npm install --save-dev github:ArcticGizmo/cy-pressed-for-time
# cypress is a peer dependency (>=13) — you already have it
```

A bare `github:` spec tracks the default branch, so pin a tag or commit to keep
installs reproducible:

```bash
npm install --save-dev github:ArcticGizmo/cy-pressed-for-time#v0.1.0
```

The package builds itself on install — npm clones the repo, installs the dev
toolchain and runs the `prepare` script (`tsup`) — so `dist/` is never committed.
Installing with `--ignore-scripts` skips that build and the CLI will not run.

Once published, the usual `npm install --save-dev cypress-pool-runner` works and
no install-time build is needed.

## Quick start

Create `cypress-pool-runner.config.ts` in your project root:

```ts
import { defineConfig } from 'cypress-pool-runner';

export default defineConfig({
  concurrency: 6, // total parallel worker slots
  specs: 'cypress/e2e/**/*.cy.ts',
  pool: [
    {
      name: 'alpha',
      weight: 3, // 3 of the 6 slots target alpha
      env: { CYPRESS_BASE_URL: 'https://alpha.example.com', CYPRESS_AUTH_TOKEN: '…' },
    },
    {
      name: 'beta',
      weight: 1, // 1 slot targets beta
      env: { CYPRESS_BASE_URL: 'https://beta.example.com', CYPRESS_AUTH_TOKEN: '…' },
    },
  ],
});
```

```bash
npx cypress-pool-runner run
npx cypress-pool-runner run --dry-run   # preview allocation + spec buckets
```

**No pool? No problem.** `pool` is optional. Omit it and every worker runs against your
ambient environment — the parallelism alone is a speed boost, no environment profiles
required:

```ts
export default defineConfig({
  concurrency: 6, // 6 workers, all on one default instance
  specs: 'cypress/e2e/**/*.cy.ts',
});
```

**No config file? Also fine.** The config file itself is optional. With no
`cypress-pool-runner.config.*` on disk, `concurrency` defaults to one worker per
available CPU and `specs` to Cypress's default e2e glob, so you can run on flags alone:

```bash
npx cypress-pool-runner run --concurrency 6 --spec 'cypress/e2e/**/*.cy.ts'
```

## How it works

1. **Discover** spec files from your glob.
2. **Allocate** the `concurrency` worker slots across the pool, proportional to each
   entry's `weight` (largest-remainder apportionment), honoring optional per-instance
   `maxConcurrency` caps.
3. **Distribute** specs across the slots — balanced by recorded timings when available
   (longest-processing-time bin-packing), round-robin on the first run.
4. **Run** one forked worker per slot, with that instance's `env` injected. Each worker
   invokes the Cypress Module API on its bucket of specs.
5. **Retry** (optional) failed specs on a *different* instance.
6. **Report** an aggregated, spec-level summary and optional JSON/JUnit files.

### Environment injection

Each pool entry's `env` map is injected into its worker process. Cypress automatically
exposes any `CYPRESS_`-prefixed variable to tests via `Cypress.env()` (with the prefix
stripped), so `CYPRESS_BASE_URL` becomes `Cypress.env('BASE_URL')` and also sets the
base URL — no plugin required. Non-prefixed variables are available to your
`setupNodeEvents` via `process.env`.

## Configuration reference

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `concurrency` | `number` | one per available CPU | Total parallel worker slots. |
| `specs` | `string \| string[]` | `cypress/e2e/**/*.cy.{js,jsx,ts,tsx}` | Spec glob(s). |
| `pool` | `PoolEntry[]` | `[{ name: 'default', env: {} }]` | Environment profiles (see below). Omit to run every worker against the ambient environment. |
| `retries` | `number` | `0` | Times a failed spec is retried on a different instance. |
| `timingsFile` | `string` | `.cypress-pool-runner/timings.json` | Where spec durations are persisted. |
| `cypress` | `object` | — | Options forwarded to `cypress.run()` (e.g. `browser`, `headed`). |
| `hooks` | `object` | — | Lifecycle hooks (see below). |
| `report` | `{ json?, junit? }` | — | Report file paths. |
| `events` | `boolean \| object` | — | NDJSON event stream (see [Event stream](#event-stream)). |

**`PoolEntry`**

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `name` | `string` | — | Identifier used in logs/reports. |
| `weight` | `number` | `1` | Share of the worker slots. |
| `maxConcurrency` | `number` | unlimited | Cap on slots targeting this instance. |
| `env` | `Record<string,string>` | — | Variables injected into the worker. |

**`hooks`** — all optional, run in the orchestrator's Node context (not in the browser):

| Hook | When | On error |
|------|------|----------|
| `beforeAll()` | once before any worker | aborts the run |
| `afterAll()` | once after all workers (always) | logged |
| `beforeWorker(entry)` | before each worker forks | fails that slot cleanly |
| `afterWorker(entry)` | after each worker finishes | logged |

## CLI

```
cypress-pool-runner run [options]

  -c, --concurrency <n>   total parallel worker slots
  -s, --spec <glob>       spec glob (overrides config)
  -p, --pool <file>       pool JSON file (overrides config pool)
      --config <file>     path to config file
      --retries <n>       retry failed specs N times on a different instance
      --report-json <f>   write a JSON summary to this path
      --report-junit <f>  write a JUnit XML report to this path
      --events            write an NDJSON event log for the run
      --events-dir <d>    directory for per-run NDJSON event logs
      --events-file <f>   write the NDJSON event log to this exact path
      --events-stdout     stream NDJSON events on stdout (suppresses human output)
      --events-live       emit per-test events as they happen
      --dry-run           print allocation + spec buckets without running
```

## Event stream

Interleaved output from six workers is unreadable. `--events` writes a newline-delimited
JSON log of the run instead — every line of worker output tagged with the slot it came
from, plus lifecycle transitions — so a viewer can group, aggregate and search it.

```bash
npx cypress-pool-runner run --events
# → .cypress-pool-runner/runs/2026-07-29T09-26-50-752Z-27da29.ndjson
```

```jsonc
{"seq":1,"t":…,"runId":"…","type":"run.started","protocol":1,"workers":3,"instances":["alpha","beta"]}
{"seq":3,"t":…,"runId":"…","type":"worker.started","worker":0,"instance":"alpha","attempt":1,"specs":["a.cy.ts"]}
{"seq":7,"t":…,"runId":"…","type":"line","worker":0,"stream":"stdout","text":"  Running:  a.cy.ts"}
{"seq":9,"t":…,"runId":"…","type":"spec.finished","worker":0,"spec":"a.cy.ts","ok":true,"durationMs":7}
{"seq":22,"t":…,"runId":"…","type":"run.finished","failed":false,"totalSpecs":4}
```

`worker: null` marks orchestrator-level output — the region belonging to no worker.
`seq` is gapless and monotonic, giving a stable total order and a resume cursor.

Human output is unaffected: the log is written alongside it. `--events-stdout` instead
puts NDJSON on stdout and suppresses everything else, for a parent process reading the
child's pipe.

Add `--events-live` to install a mocha reporter inside Cypress, so `spec.started` and
`test.finished` arrive **as tests run** rather than in a burst when each worker exits:

```jsonc
{"seq":60,"type":"spec.started","worker":0,"instance":"alpha","spec":"cypress/e2e/a.cy.js"}
{"seq":61,"type":"test.finished","worker":0,"spec":"cypress/e2e/a.cy.js","title":"alpha suite adds up","state":"passed","durationMs":20}
```

Event shapes are exported as TypeScript types from the package root:

```ts
import type { RunEvent } from 'cypress-pool-runner';
```

Full protocol reference: [`docs/events.md`](./docs/events.md).

## Recipes

**Just parallelize — no pool**

```ts
export default defineConfig({ concurrency: 6, specs: 'cypress/e2e/**/*.cy.ts' });
// 6 workers share one default instance; specs spread across them.
```

**Share one instance, split traffic 70/30**

```ts
pool: [
  { name: 'shared', weight: 7, env: { CYPRESS_BASE_URL: 'https://app.example.com' } },
  { name: 'canary', weight: 3, env: { CYPRESS_BASE_URL: 'https://canary.example.com' } },
];
// concurrency: 10 → 7 workers hit shared, 3 hit canary
```

**Protect a fragile instance with a cap**

```ts
{ name: 'legacy', weight: 5, maxConcurrency: 2, env: { /* … */ } }
// never more than 2 concurrent workers, overflow redistributed to others
```

**Seed/reset each tenant around its worker**

```ts
hooks: {
  beforeWorker: async (entry) => resetTenant(entry.env.CYPRESS_BASE_URL),
}
```

**GitHub Actions**

```yaml
- run: npx cypress-pool-runner run --report-junit results/junit.xml
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: e2e-results, path: results/ }
```

Commit the timings file (`.cypress-pool-runner/timings.json`) — or restore it from cache —
so distribution stays balanced across CI runs.

## Status

See [`plan.md`](./plan.md) for the full roadmap.

- **Phase 0 — Scaffolding & tooling** ✅
- **Phase 1 — Core runner MVP** ✅
- **Phase 2 — Timings-based distribution** ✅
- **Phase 3 — Resilience** ✅ (retry on a different instance, lifecycle hooks)
- **Phase 4 — Reporting & docs** ✅ (JSON + JUnit, this README)
- **Phase 5 — Hardening & release** ✅ release-ready (CI matrix, edge cases, LICENSE,
  CHANGELOG, prepublish gate) — **`npm publish` pending maintainer go-ahead**

## Development

```bash
npm install
npm run build      # dual ESM + CJS output via tsup
npm test           # vitest
npm run lint       # eslint
npm run typecheck  # tsc --noEmit
```

## License

MIT
