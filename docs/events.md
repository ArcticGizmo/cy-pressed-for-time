# Event stream protocol

`cypress-pool-runner` can emit a **newline-delimited JSON** log of everything that
happens during a run — every line of worker output, tagged with the worker slot it came
from, plus lifecycle transitions. It exists so a viewer can group, aggregate and search
a run without scraping the console.

Protocol version: **1** (`EVENTS_PROTOCOL`, carried on `run.started`).

## Enabling it

```bash
cypress-pool-runner run --events                      # .cypress-pool-runner/runs/<runId>.ndjson
cypress-pool-runner run --events-dir logs/runs        # per-run file in this directory
cypress-pool-runner run --events-file logs/latest.ndjson
cypress-pool-runner run --events-stdout               # NDJSON on stdout, nothing else
cypress-pool-runner run --events --events-live        # add live per-test events
```

Or in config:

```ts
export default defineConfig({
  events: true,                       // default directory
  // events: { dir: 'logs/runs' },
  // events: { file: 'logs/latest.ndjson' },
  // events: { stdout: true },
  // events: { live: true },
});
```

`--events-stdout` suppresses all human-readable output — including the summary table —
so stdout carries nothing but events. Use it when a parent process is reading the child's
pipe. Every other mode leaves the normal console output untouched.

Asking only for `stdout` writes no file. Any of `dir`/`file` (or a bare `--events`) does.

**A log file is truncated on open — one file is one run.** `seq` restarts at 1 each run,
so appending a second run to a fixed `--events-file` path would produce duplicate sequence
numbers and two `run.started` events in one stream. Use `dir` mode to keep history.

### Live mode

`--events-live` installs a mocha reporter inside Cypress so `spec.started` and
`test.finished` arrive as work happens. Without it, the first structured news of a spec is
the burst of `spec.finished` events at worker exit.

The cost is small and worth knowing: the reporter replaces mocha's per-test tree in the
console with an equivalent rendering (`✓ suite test (20ms)`), and Cypress's own output —
run banner, per-spec header, results block, summary table — is unaffected. If you have
already set `cypress.reporter` yourself, live mode stands down with a warning rather than
overwriting your choice.

## Envelope

Every event carries:

| Field | Type | Meaning |
|---|---|---|
| `seq` | `number` | 1-based, gapless, monotonic. Total order across interleaved workers, and a resume cursor. |
| `t` | `number` | Emission time, epoch milliseconds. |
| `runId` | `string` | Run identifier; also the default filename stem. |
| `type` | `string` | Discriminator for the payload below. |

Run ids look like `2026-07-29T09-26-50-752Z-27da29` — filename-safe on Windows, and they
sort chronologically as strings, so a runs directory lists in order.

## Events

### `run.started`

Always `seq: 1`. Everything needed to lay out a UI before any output arrives.

```jsonc
{"seq":1,"t":1785000000000,"runId":"…","type":"run.started",
 "protocol":1,"cwd":"/repo","concurrency":3,"totalSpecs":4,
 "workers":3,"instances":["alpha","beta"],"usedTimings":false}
```

`workers` counts slots that received at least one spec — empty buckets are dropped, so
this can be lower than `concurrency`.

### `worker.started`

One per slot, emitted before the `beforeWorker` hook runs, so every slot has a start
event even if the hook then fails it. `attempt` is 1 on the first pass, 2+ on a retry.

```jsonc
{"type":"worker.started","worker":0,"instance":"alpha","attempt":1,
 "baseUrl":"http://alpha","specs":["cypress/e2e/a.cy.ts","cypress/e2e/d.cy.ts"]}
```

### `line`

One line of output. **`worker` is `null` for orchestrator-level output** — the region
that belongs to no worker.

```jsonc
{"type":"line","worker":0,"stream":"stdout","text":"  Running:  cypress/e2e/a.cy.ts"}
{"type":"line","worker":null,"stream":"stdout","text":"Retry 1/1: re-running 1 failed spec(s)…"}
```

Text is verbatim — trailing `\r` stripped, ANSI escapes preserved. The consumer decides
whether to render or strip them. Cypress writes plain text when its stdout is a pipe
(which it always is here) unless `FORCE_COLOR` is set.

### `spec.started` *(live mode only)*

```jsonc
{"type":"spec.started","worker":0,"instance":"alpha","spec":"cypress/e2e/a.cy.ts"}
```

### `test.finished` *(live mode only)*

One per test, as it completes. `title` is the full mocha title including parent
`describe` blocks. `error` carries the first line of the assertion failure; the full
stack is already in the worker's raw `line` output.

```jsonc
{"type":"test.finished","worker":1,"instance":"beta","spec":"cypress/e2e/b.cy.ts",
 "title":"beta suite nested group fails on purpose",
 "titlePath":["beta suite","nested group","fails on purpose"],
 "state":"failed","durationMs":20,"error":"expected 'x' to equal 'y'",
 "location":{"file":"cypress/e2e/b.cy.ts","line":6,"column":66}}
```

`state` is `passed`, `failed`, or `pending` (a skipped test).

`titlePath` is the suite titles and the test title **unflattened**. `title` is these joined with
spaces, and the boundaries cannot be recovered from it — so anything that needs the structure
should read `titlePath`.

`location` is where the failure happened, taken from Cypress' own code frame — the failing
statement, not the `it(...)` declaration. `file` is spec-relative and POSIX, matching `spec`.
Present for failures that carry a usable frame; absent for passes. **Prefer it over inferring a
line by searching the spec**, which cannot handle a dynamically built title and picks the wrong one
when two describes hold identically named tests.

### `spec.finished`

```jsonc
{"type":"spec.finished","worker":1,"instance":"beta","spec":"cypress/e2e/b.cy.ts",
 "ok":false,"tests":1,"passes":0,"failures":1,"durationMs":7,
 "screenshots":["C:\\proj\\cypress\\screenshots\\b.cy.ts\\suite -- fails (failed).png"]}
```

`screenshots` holds the **absolute** paths Cypress captured for the spec, exactly as Cypress
resolved them — so a consumer never has to know where the project's `screenshotsFolder` points, or
reconstruct Cypress' filename scheme. Omitted when the spec captured none. Unlike `spec`, these are
left in platform form: they are paths to open, not identities to match.

> **These arrive in a burst when the worker finishes, not as each spec completes.** The
> Cypress Module API resolves once for the whole bucket, so authoritative per-spec data
> isn't available before then. Enable live mode for progress as it happens; these remain
> the authoritative totals either way.

Spec paths are always POSIX-style, matching the glob that discovered them, so a
`spec.started` and its `spec.finished` correlate on every platform. (Cypress itself
reports Windows paths with backslashes; the runner normalizes at that boundary.)

### `worker.finished`

`status: "error"` means Cypress could not run at all (or a `beforeWorker` hook threw);
`message` carries why.

```jsonc
{"type":"worker.finished","worker":1,"instance":"beta","status":"failed",
 "totalTests":1,"totalPassed":0,"totalFailed":1,
 "failedSpecs":["cypress/e2e/b.cy.ts"],"durationMs":7}
```

### `retry.started`

```jsonc
{"type":"retry.started","attempt":1,"of":1,"specs":["cypress/e2e/b.cy.ts"]}
```

### `run.finished`

Last event of a successful run.

```jsonc
{"type":"run.finished","failed":false,"totalSpecs":4,"passedSpecs":4,"failedSpecs":0,
 "retriedSpecs":1,"recoveredSpecs":1,"totalTests":4,"totalPassed":4,"totalFailed":0,
 "durationMs":812}
```

### `run.failed`

The run aborted before producing a summary — bad config, no specs matched, a throwing
`beforeAll`. Replaces `run.finished`.

```jsonc
{"type":"run.failed","message":"No specs matched: \"cypress/e2e/**/*.nope.ts\"","durationMs":4}
```

## Consumer notes

**Ordering.** `seq` is authoritative. Within a single worker, `stdout` and `stderr` are
separate pipes, so their *relative* interleaving is not guaranteed to match the order the
child actually wrote them — a stderr line can land a few `seq` values before a stdout line
written earlier. Don't reconstruct a single "terminal transcript" from the two and expect
it to be faithful; group by `stream`, or accept the approximation.

**Tailing a live file.** Track a byte offset, and hold back the trailing partial line —
the file is appended while you read, so you will see half-written records. Open shared
(`FileShare.ReadWrite` on .NET) or the runner's own writes will fail. A truncated or
shrunken file means a new run reused the path: reset the offset.

**Throughput.** Six workers in full flow produce output in large bursts. Read on a
background thread and batch before touching a UI collection — appending per-line to an
observable collection on the UI thread will lock up.

**Types.** The TypeScript definitions are exported from the package root, so a JS/TS
consumer can `import type { RunEvent } from 'cypress-pool-runner'` and get an exhaustive
discriminated union on `type`.

**Forward compatibility.** Ignore event types you don't recognise rather than failing —
new ones may be added within protocol 1. Check `protocol` on `run.started` and refuse a
major version you don't understand.

## How live mode works

Cypress loads the mocha reporter (`reporter.cjs`) inside its own process, and anything that
reporter writes to stdout surfaces on the stdout of the Node process that called
`cypress.run()` — which the orchestrator is already piping and reading line by line. The
reporter writes one prefixed JSON object per event (`##cpr:v1 {…}`); the orchestrator
recognises the prefix, lifts those lines out of the raw output, and re-emits them as
`spec.started` / `test.finished` with the worker attribution it already knows.

Cypress instantiates one reporter per spec, and the root suite carries the spec's path —
that's where spec attribution comes from. Individual tests report no file.

There is no separate channel, socket, or temp file: the existing stdout pipe carries both
raw output and structured events, distinguished by the prefix.
