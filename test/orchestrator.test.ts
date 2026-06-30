import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runPool } from '../src/orchestrator';
import type { PoolRunnerConfig } from '../src/types';

const workerModule = fileURLToPath(new URL('./fixtures/fake-worker.mjs', import.meta.url));
const projectCwd = fileURLToPath(new URL('./fixtures/project', import.meta.url));

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('runPool (integration, real forks via stub worker)', () => {
  it('injects per-instance env and aggregates results across the pool', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 3,
      specs: 'cypress/e2e/**/*.cy.ts',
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
    const alpha = summary.results.filter((r) => r.instanceName === 'alpha');
    const beta = summary.results.filter((r) => r.instanceName === 'beta');
    expect(alpha.length).toBe(2);
    expect(beta.length).toBe(1);
    expect(alpha.every((r) => r.baseUrl === 'http://alpha')).toBe(true);
    expect(beta.every((r) => r.baseUrl === 'http://beta')).toBe(true);

    // The forced-fail instance produced the only failures.
    expect(beta[0]?.status).toBe('failed');
    expect(alpha.every((r) => r.status === 'passed')).toBe(true);
  });

  it('reports a clean pass when no instance fails', async () => {
    const config: PoolRunnerConfig = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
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
});
