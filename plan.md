# pool-runner — Implementation Plan

A Cypress orchestrator that runs specs in parallel across a **user-defined pool of
environment profiles** ("instances"), injecting each profile's variables into its
worker process. Users decide how to **divide traffic** across the pool via weights —
sharing a single instance across many workers is fully supported and never blocked.

> **Package name:** `cypress-pool-runner` (follows the `cypress-*` ecosystem convention).
> **Target environments:** local dev machines and GitHub Actions runners — for teams not
> using Cypress Cloud. Cross-machine distribution is explicitly out of scope.

---

## 1. Goals & non-goals

**Goals**
- Run a Cypress suite faster by sharding specs across N parallel worker processes.
- Let each worker target a distinct **environment profile** from a pool, injected as
  env vars (so tests transparently hit different tenants/instances).
- Let users **divide traffic however they want** — including pointing many workers at
  one shared instance. We provide sensible defaults, not hard limits.
- Be reliable where `cypress-parallel` is flaky (distribution) and capable where
  `cypress-split` can't go (per-worker environments).

**Non-goals (v1)**
- A recording dashboard / server (that was the sorry-cypress route — rejected).
- Provisioning or tearing down the instances themselves (we consume a pool the user
  supplies; lifecycle *hooks* are offered so users can seed/reset their own).
- **Cross-machine distribution — out of scope.** This is a *local + single-runner* speed-up
  (dev machines and a single GitHub Actions runner) for teams not on Cypress Cloud. v1 is
  single-host, multi-process. (Splitting a suite across multiple CI runners is a separate
  concern that `cypress-split` already covers.)

---

## 2. Decisions locked in (from clarifying questions)

| # | Question | Decision |
|---|----------|----------|
| Q1 | How are specs/workers mapped to instances? | **Weighted shares per instance.** Each pool entry has a `weight` (default 1); the parallel slots are distributed proportionally. Sharing is the natural result of `slots > instances`. |
| Q2 | How is parallelism expressed? | **Global concurrency count + optional per-instance cap.** One total worker count; an optional `maxConcurrency` per entry protects fragile instances. Omit the cap for unrestricted sharing. |
| Q3 | Package language / format? | **TypeScript, compiled to dual ESM + CJS** with type declarations and a typed `defineConfig` helper. |
| Q4 | Failure handling? | **Retry failed specs once on a *different* instance** (falls back to same instance if only one exists), to separate flaky-tenant issues from real failures. |

### Design reversal recorded
The earlier draft enforced `workers ≤ pool size` (one worker per unique instance).
**This limit is removed.** Instances may be shared and traffic divided freely; the
weighted allocator replaces the hard cap. Any protection is opt-in via per-instance
`maxConcurrency`.

---

## 3. How it works (verified mechanics)

1. **Injection channel — `CYPRESS_`-prefixed env vars.** Cypress automatically reads
   any `CYPRESS_*` OS env var into `Cypress.env()` (stripping the prefix), and decodes
   JSON-stringified values into objects. A pool entry's `env` map is therefore consumed
   by tests with **zero plugin code** in the user's project. Non-prefixed vars still
   reach `setupNodeEvents` via `process.env`.
2. **One child process per worker slot.** The Cypress Module API (`cypress.run(...)`)
   is **not safe to run concurrently in a single Node process**, so each slot is a
   forked child with its own `env`. This is also exactly what we need to give each
   worker a different profile.
3. **Results without scraping stdout.** `cypress.run()` resolves with a structured
   results object *even on failure*; the worker returns it to the parent over IPC.

```ts
// the conceptual core
const child = fork(workerEntry, [], { env: { ...process.env, ...poolEntry.env } });
child.send({ specs: bucket });            // assigned specs for this slot
// worker.ts → cypress.run({ spec: specs.join(','), ... }).then(r => process.send(r))
```

---

## 4. Allocation model (the heart of v1)

Given `concurrency = N` total slots and a pool of entries each with `weight` (default 1)
and optional `maxConcurrency`:

1. **Distribute N slots by weight** using the largest-remainder (Hamilton) method so
   proportions are exact and rounding is fair. e.g. `[A:w3, B:w1]`, N=8 → A:6, B:2.
2. **Apply per-instance caps.** Clamp any instance to its `maxConcurrency`; redistribute
   the freed slots to uncapped instances by weight. If the sum of caps < N, lower N and
   **warn** (can't honor the requested parallelism).
3. **Bind each slot to its instance's `env`.**
4. **Shard specs across the N slots** (Phase 1: round-robin; Phase 2: timings-based
   bin-packing). Slots on the same instance still receive *disjoint* specs — a spec runs
   once (except on retry). Balancing slot *duration* means each instance's traffic share
   ≈ its slot count ≈ its weight.

Edge cases to handle: `N < #instances` (low-weight instances may get 0 slots — warn that
they're idle); zero/negative weights; empty pool; `N` larger than total specs.

---

## 5. Public surface

### Config file — `cypress-pool-runner.config.ts`
```ts
import { defineConfig } from 'cypress-pool-runner';

export default defineConfig({
  concurrency: 6,                          // total parallel worker slots
  specs: 'cypress/e2e/**/*.cy.ts',         // glob or array of globs
  retries: 1,                              // failed specs retried on a different instance
  timingsFile: '.cypress-pool-runner/timings.json',
  cypress: { browser: 'chrome' },          // passthrough to cypress.run()

  pool: [
    {
      name: 'alpha',
      weight: 3,                           // gets 3x the slots of a weight-1 entry
      maxConcurrency: 4,                   // optional cap (omit = unrestricted)
      env: {
        CYPRESS_BASE_URL: 'https://alpha.api.example.com',
        CYPRESS_AUTH_TOKEN: '…',
      },
    },
    {
      name: 'beta',
      weight: 1,
      env: {
        CYPRESS_BASE_URL: 'https://beta.api.example.com',
        CYPRESS_AUTH_TOKEN: '…',
      },
    },
  ],

  // optional lifecycle hooks (run in the orchestrator's Node context)
  hooks: {
    // beforeWorker: async (slot) => { /* seed/reset this instance */ },
    // afterWorker:  async (slot, result) => { /* cleanup */ },
  },
});
```

### CLI
```bash
npx cypress-pool-runner run                          # uses cypress-pool-runner.config.ts
npx cypress-pool-runner run --concurrency 8 --spec "cypress/e2e/auth/**"
npx cypress-pool-runner run --pool ./tenants.json    # pool from JSON instead of config
npx cypress-pool-runner run --dry-run                # print allocation + spec buckets, run nothing
```

---

## 6. Architecture / module layout
```
src/
  cli.ts            # arg parsing (commander), resolve config, dispatch
  config.ts         # load + validate config (zod schema), defineConfig helper
  pool.ts           # weighted slot allocation + per-instance caps (Hamilton method)
  specs.ts          # glob discovery, timings load, distribution (round-robin → LPT)
  orchestrator.ts   # fork slots, manage concurrency, aggregate, retries, teardown
  worker.ts         # fork target: cypress.run() with injected env → IPC results
  report.ts         # merge results, summary table + JSON, persist timings, exit code
  log.ts            # per-slot prefixed, interleave-safe output
  types.ts          # shared types
bin/cypress-pool-runner   # thin shim → dist/cli
```

---

## 7. Phased delivery

Each phase is independently shippable and ends with a concrete, testable deliverable.

### Phase 0 — Scaffolding & tooling
- TypeScript project; **tsup** for dual ESM+CJS build + `.d.ts`; `exports` map in
  package.json; `bin` entry; Node ≥ 18 engines.
- Vitest, ESLint + Prettier, basic CI (lint + test + build).
- **Exit criteria:** `npm run build` emits dual output; `npx pool-runner --help` works.

### Phase 1 — Core runner MVP
- `config.ts` load + zod validation; `defineConfig` typed helper.
- `specs.ts` glob discovery; **round-robin** distribution across slots.
- `pool.ts` **weighted slot allocation + per-instance cap** with redistribution + warnings.
- `orchestrator.ts` fork one worker per slot with injected `env`; bounded concurrency.
- `worker.ts` runs `cypress.run()` and returns results over IPC.
- `report.ts` aggregate pass/fail counts; correct **process exit code**.
- `log.ts` per-slot prefixed output; `--dry-run`; SIGINT kills all children.
- **Exit criteria:** a real suite runs across a 2+ entry pool, each hitting its own
  `CYPRESS_BASE_URL`; weights visibly change slot distribution; non-zero exit on failure.

### Phase 2 — Smart distribution (timings)
- Persist per-spec durations to `timingsFile`; **LPT (longest-processing-time)
  bin-packing** to balance slot wall-clock.
- Drift threshold (default 10%) before rewriting timings to avoid churn.
- First-run fallback to round-robin when no timings exist.
- **Exit criteria:** balanced slot durations on the second run; timings file stable
  when durations are unchanged.

### Phase 3 — Resilience
- **Retry failed specs once on a different instance** (track which instance each spec
  ran on; pick another; fall back to same if pool size 1). Report distinguishes
  first-pass vs retry outcomes.
- `hooks.beforeWorker` / `hooks.afterWorker` (+ `beforeAll`/`afterAll`) for user-owned
  seed/reset, with error handling that fails the slot cleanly.
- Robust teardown on signals/crashes; orphan-process safety.
- **Exit criteria:** an injected-flaky spec passes on retry against a second instance;
  hooks fire in order and surface errors.

### Phase 4 — Reporting & DX
- Summary table (per-instance + totals, tabular-aligned) and machine-readable JSON.
- Optional merge of Cypress reporter output (mochawesome / junit) into one report.
- README with the mental model, config reference, recipes; typed config examples.
- **Exit criteria:** one merged report across all slots; documented end to end.

### Phase 5 — Hardening & release
- Cross-platform test pass (Windows-first, given dev environment), large-pool and
  edge-case tests (0 weight, caps < N, specs < slots).
- Example repo / self-test suite exercised in CI.
- Semver, changelog, `npm publish` (consider provenance). Decide final package name.
- **Exit criteria:** green CI on Windows + Linux; published prerelease usable via `npx`.

---

## 8. Risks & how we mitigate

| Risk | Mitigation |
|------|------------|
| Concurrent Cypress runs thrash the machine (CPU/RAM/ports) | Bounded concurrency; document realistic limits; `--dry-run` to preview. |
| **Shared backend capacity** (one DB / rate limiter behind many tenants) | Separate instances isolate *data*, not *infra*. Per-instance `maxConcurrency` + docs; recommend load-checking the API. |
| Interleaved, unreadable output | Per-slot prefixing; buffer-per-spec flush option. |
| Timings file churn / instability | Drift threshold before rewrite (borrowed from cypress-split). |
| In-process `cypress.run` concurrency bugs | Strict one-process-per-slot via `fork`; never run two in one process. |
| Cross-platform spawn quoting (Windows) | Use `fork` (not shell) and pass jobs over IPC, not argv strings. |

---

## 9. Resolved decisions & remaining questions

**Resolved:**
1. **Package name** → `cypress-pool-runner` (ecosystem convention).
2. **Lifecycle hooks** → deferred to **Phase 3** as planned.
3. **Reporter strategy** → console summary + JSON for v1; merged mochawesome/junit
   deferred to **Phase 4**.
4. **Pool secrets** → inline in config for v1; `.env`/secrets-file sourcing deferred.
   (README will still recommend keeping the config out of version control or using env
   interpolation manually until first-class support lands.)
5. **Cross-machine distribution** → **out of scope.** Targets local dev + a single
   GitHub Actions runner only.

**Still to confirm (don't block Phase 0/1):**
6. **Browser & headed/headless** defaults, and which `cypress.run()` options are
   first-class flags vs passthrough.
7. **Min supported Cypress / Node versions** for the support matrix (current lean:
   Cypress ≥ 13, Node ≥ 18).

---

## 10. Prior art (deliberately referenced, not reinvented)
- **cypress-split** — index-based splitting + timings bin-packing inside one process.
  We borrow its distribution algorithm; it can't do per-worker environments.
- **cypress-parallel** — spawns worker processes via a weights file; distribution is the
  unreliable part we aim to beat.
- **Cypress Module API** & **`CYPRESS_` env var injection** — the two platform features
  this package is built on.
