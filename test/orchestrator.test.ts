import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { RunEvent } from '../src/events';
import { runPool } from '../src/orchestrator';
import type { PoolRunnerConfig } from '../src/types';

const workerModule = fileURLToPath(new URL('./fixtures/fake-worker.mjs', import.meta.url));
const projectCwd = fileURLToPath(new URL('./fixtures/project', import.meta.url));

let tmp: string;
let timingsFile: string;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Keep timings writes out of the fixtures dir.
  tmp = mkdtempSync(join(tmpdir(), 'cpr-orch-'));
  timingsFile = join(tmp, 'timings.json');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe('runPool (integration, real forks via stub worker)', () => {
  it('injects per-instance env and aggregates results across the pool', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 3,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      pool: [
        { name: 'alpha', weight: 2, env: { CYPRESS_BASE_URL: 'http://alpha' } },
        {
          name: 'beta',
          weight: 1,
          env: { CYPRESS_BASE_URL: 'http://beta', CYPRESS_FORCE_FAIL: '1' },
        },
      ],
    };

    const summary = await runPool(config, { cwd: projectCwd, workerModule });

    // 4 specs across 3 workers (alpha x2, beta x1).
    expect(summary.totalSpecs).toBe(4);
    expect(summary.totalTests).toBe(4);
    expect(summary.totalPassed).toBe(3);
    expect(summary.totalFailed).toBe(1);
    expect(summary.failed).toBe(true);

    // Env injection: each worker observed its own instance's CYPRESS_BASE_URL.
    const alpha = summary.workerResults.filter((r) => r.instanceName === 'alpha');
    const beta = summary.workerResults.filter((r) => r.instanceName === 'beta');
    expect(alpha.length).toBe(2);
    expect(beta.length).toBe(1);
    expect(alpha.every((r) => r.baseUrl === 'http://alpha')).toBe(true);
    expect(beta.every((r) => r.baseUrl === 'http://beta')).toBe(true);

    // The forced-fail instance produced the only failures.
    expect(beta[0]?.status).toBe('failed');
    expect(alpha.every((r) => r.status === 'passed')).toBe(true);
  });

  it('runs a plain suite in parallel with no pool configured', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      // No pool: falls back to a single "default" instance shared across both slots.
    };

    const summary = await runPool(config, { cwd: projectCwd, workerModule });

    // 4 specs split across 2 workers, all on the default instance, all passing.
    expect(summary.totalSpecs).toBe(4);
    expect(summary.failed).toBe(false);
    expect(summary.totalPassed).toBe(4);
    expect(summary.workerResults.length).toBe(2);
    expect(summary.workerResults.every((r) => r.instanceName === 'default')).toBe(true);
  });

  it('reports a clean pass when no instance fails', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta' } },
      ],
    };

    const summary = await runPool(config, { cwd: projectCwd, workerModule });

    expect(summary.failed).toBe(false);
    expect(summary.totalFailed).toBe(0);
    expect(summary.totalPassed).toBe(4);
  });

  it('persists per-spec timings after a run', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta' } },
      ],
    };

    await runPool(config, { cwd: projectCwd, workerModule });

    const saved = JSON.parse(readFileSync(timingsFile, 'utf8')) as Record<string, number>;
    expect(Object.keys(saved).sort()).toEqual([
      'cypress/e2e/a.cy.ts',
      'cypress/e2e/b.cy.ts',
      'cypress/e2e/c.cy.ts',
      'cypress/e2e/d.cy.ts',
    ]);
    expect(Object.values(saved).every((v) => typeof v === 'number')).toBe(true);
  });

  it('retries failed specs on a different instance and recovers', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      retries: 1,
      pool: [
        // beta forces failures; alpha passes. Failed specs should move to alpha.
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta', CYPRESS_FORCE_FAIL: '1' } },
      ],
    };

    const summary = await runPool(config, { cwd: projectCwd, workerModule });

    // The two specs that failed on beta were retried on alpha and recovered.
    expect(summary.failed).toBe(false);
    expect(summary.failedSpecs).toBe(0);
    expect(summary.recoveredSpecs).toBe(2);
    expect(summary.retriedSpecs).toBe(2);
    // First pass (2 workers) + one retry worker.
    expect(summary.workerResults.length).toBe(3);
    const recovered = summary.outcomes.filter((o) => o.attempts > 1);
    expect(recovered.every((o) => o.instance === 'alpha' && o.passed)).toBe(true);
  });

  it('runs lifecycle hooks in the orchestrator context', async () => {
    const calls: string[] = [];
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta' } },
      ],
      hooks: {
        beforeAll: () => {
          calls.push('beforeAll');
        },
        afterAll: () => {
          calls.push('afterAll');
        },
        beforeWorker: (entry) => {
          calls.push(`beforeWorker:${entry.name}`);
        },
        afterWorker: (entry) => {
          calls.push(`afterWorker:${entry.name}`);
        },
      },
    };

    await runPool(config, { cwd: projectCwd, workerModule });

    expect(calls.filter((c) => c === 'beforeAll')).toHaveLength(1);
    expect(calls.filter((c) => c === 'afterAll')).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('beforeWorker:'))).toHaveLength(2);
    expect(calls.filter((c) => c.startsWith('afterWorker:'))).toHaveLength(2);
    expect(calls[0]).toBe('beforeAll');
    expect(calls.at(-1)).toBe('afterAll');
  });

  it('writes an NDJSON event log describing the whole run', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      events: { dir: join(tmp, 'runs') },
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta', CYPRESS_FORCE_FAIL: '1' } },
      ],
    };

    await runPool(config, { cwd: projectCwd, workerModule, runId: 'run-test' });

    const events = readFileSync(join(tmp, 'runs', 'run-test.ndjson'), 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as RunEvent);

    // seq is gapless and monotonic across interleaved workers — the consumer's total order.
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));

    const started = events[0];
    expect(started?.type).toBe('run.started');
    expect(started?.type === 'run.started' && started.workers).toBe(2);
    expect(started?.type === 'run.started' && started.instances.sort()).toEqual(['alpha', 'beta']);

    // Both slots start, and every spec is accounted for exactly once.
    expect(events.filter((e) => e.type === 'worker.started')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'worker.finished')).toHaveLength(2);
    const specs = events.filter((e) => e.type === 'spec.finished');
    expect(specs).toHaveLength(4);
    expect(specs.every((e) => e.type === 'spec.finished' && typeof e.worker === 'number')).toBe(
      true,
    );

    // Orchestrator-level output is tagged worker: null — the "outside the runner" region.
    const orchestratorLines = events.filter((e) => e.type === 'line' && e.worker === null);
    expect(orchestratorLines.length).toBeGreaterThan(0);

    const finished = events.at(-1);
    expect(finished?.type).toBe('run.finished');
    expect(finished?.type === 'run.finished' && finished.failed).toBe(true);
    expect(finished?.type === 'run.finished' && finished.totalSpecs).toBe(4);
  });

  it('lifts live reporter output into spec.started and test.finished events', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      events: { file: join(tmp, 'live.ndjson'), live: true },
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta', CYPRESS_FORCE_FAIL: '1' } },
      ],
    };

    await runPool(config, { cwd: projectCwd, workerModule });

    const events = readFileSync(join(tmp, 'live.ndjson'), 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as RunEvent);

    // One of each per spec, attributed to the worker that emitted it.
    expect(events.filter((e) => e.type === 'spec.started')).toHaveLength(4);
    const tests = events.filter((e) => e.type === 'test.finished');
    expect(tests).toHaveLength(4);
    expect(tests.every((e) => e.type === 'test.finished' && typeof e.worker === 'number')).toBe(
      true,
    );

    // The failing instance's tests carry their error; the reporter lines themselves
    // must not also show up as raw `line` events.
    const failed = tests.filter((e) => e.type === 'test.finished' && e.state === 'failed');
    expect(failed).toHaveLength(2);
    expect(failed[0]?.type === 'test.finished' && failed[0].error).toBe('expected 1 to equal 2');
    expect(events.some((e) => e.type === 'line' && e.text.includes('##cpr'))).toBe(false);

    // The structured extras survive the reporter → orchestrator hop: the unflattened title, and
    // the failure's own location (which is what spares a consumer from scanning the spec).
    const first = failed[0];
    expect(first?.type === 'test.finished' && first.titlePath).toEqual([
      'cypress/e2e/b.cy.ts',
      'works',
    ]);
    expect(first?.type === 'test.finished' && first.location).toEqual({
      file: 'cypress/e2e/b.cy.ts',
      line: 7,
      column: 42,
    });

    // Passing tests carry the title path but no location — there is no failure to point at.
    const passed = tests.find((e) => e.type === 'test.finished' && e.state === 'passed');
    expect(passed?.type === 'test.finished' && passed.location).toBeUndefined();
    expect(passed?.type === 'test.finished' && passed.titlePath).toHaveLength(2);
  });

  it('leaves a user-configured cypress reporter alone', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 1,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      events: { file: join(tmp, 'clash.ndjson'), live: true },
      cypress: { reporter: 'mochawesome' },
      pool: [{ name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } }],
    };

    await runPool(config, { cwd: projectCwd, workerModule });

    const events = readFileSync(join(tmp, 'clash.ndjson'), 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as RunEvent);

    expect(events.filter((e) => e.type === 'test.finished')).toHaveLength(0);
    expect(
      events.some((e) => e.type === 'line' && e.text.includes('events.live ignored')),
    ).toBe(true);
  });

  it('records a run.failed event when the run cannot start', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 1,
      specs: 'cypress/e2e/**/*.nope.ts',
      timingsFile,
      events: { file: join(tmp, 'fail.ndjson') },
      pool: [{ name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } }],
    };

    await expect(runPool(config, { cwd: projectCwd, workerModule })).rejects.toThrow(/No specs/);

    const events = readFileSync(join(tmp, 'fail.ndjson'), 'utf8')
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l) as RunEvent);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('run.failed');
  });

  it('fails a slot cleanly when beforeWorker throws', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      timingsFile,
      pool: [
        { name: 'alpha', env: { CYPRESS_BASE_URL: 'http://alpha' } },
        { name: 'beta', env: { CYPRESS_BASE_URL: 'http://beta' } },
      ],
      hooks: {
        beforeWorker: (entry) => {
          if (entry.name === 'beta') throw new Error('seed failed');
        },
      },
    };

    const summary = await runPool(config, { cwd: projectCwd, workerModule });

    expect(summary.failed).toBe(true);
    const betaWorker = summary.workerResults.find((r) => r.instanceName === 'beta');
    expect(betaWorker?.status).toBe('error');
    expect(betaWorker?.message).toMatch(/beforeWorker/);
  });
});
