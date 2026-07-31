import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { applyOverrides, loadConfig, validateConfig } from './config';
import type { PoolRunnerConfig } from './types';

const valid: PoolRunnerConfig = {
  concurrency: 4,
  specs: 'cypress/e2e/**/*.cy.ts',
  pool: [{ name: 'a', env: { CYPRESS_BASE_URL: 'http://a' } }],
};

describe('validateConfig', () => {
  it('accepts a valid config', () => {
    expect(validateConfig(valid)).toMatchObject({ concurrency: 4 });
  });

  it('rejects an invalid concurrency with a readable error', () => {
    expect(() =>
      validateConfig({ concurrency: 0, specs: 'x', pool: [{ name: 'a', env: {} }] }),
    ).toThrow(/concurrency/);
  });

  it('defaults the pool to a single "default" instance when omitted', () => {
    const result = validateConfig({ concurrency: 4, specs: 'x' });
    expect(result.pool).toEqual([{ name: 'default', env: {} }]);
  });

  it('defaults the pool when explicitly empty', () => {
    const result = validateConfig({ concurrency: 1, specs: 'x', pool: [] });
    expect(result.pool).toEqual([{ name: 'default', env: {} }]);
  });

  it('supplies defaults for concurrency and specs when omitted', () => {
    const result = validateConfig({});
    expect(result.concurrency).toBeGreaterThanOrEqual(1);
    expect(result.specs).toBe('cypress/e2e/**/*.cy.{js,jsx,ts,tsx}');
    expect(result.pool).toEqual([{ name: 'default', env: {} }]);
  });

  it('rejects non-string env values', () => {
    expect(() =>
      validateConfig({ concurrency: 1, specs: 'x', pool: [{ name: 'a', env: { PORT: 8080 } }] }),
    ).toThrow();
  });
});

describe('loadConfig', () => {
  it('falls back to defaults when no config file is present', async () => {
    // `src/` has no cypress-pool-runner.config.*, and discovery is non-recursive.
    const result = await loadConfig({ cwd: resolve(process.cwd(), 'src') });
    expect(result.concurrency).toBeGreaterThanOrEqual(1);
    expect(result.specs).toBe('cypress/e2e/**/*.cy.{js,jsx,ts,tsx}');
    expect(result.pool).toEqual([{ name: 'default', env: {} }]);
  });

  it('still errors when an explicit --config path is missing', async () => {
    await expect(loadConfig({ configPath: 'nope.config.ts' })).rejects.toThrow(
      /Config file not found/,
    );
  });
});

describe('applyOverrides', () => {
  it('overrides concurrency and specs when provided', () => {
    const result = applyOverrides(valid, { concurrency: 8, spec: 'only/this.cy.ts' });
    expect(result.concurrency).toBe(8);
    expect(result.specs).toBe('only/this.cy.ts');
  });

  it('keeps config values when overrides are absent', () => {
    const result = applyOverrides(valid, {});
    expect(result.concurrency).toBe(4);
    expect(result.specs).toBe('cypress/e2e/**/*.cy.ts');
  });
});
