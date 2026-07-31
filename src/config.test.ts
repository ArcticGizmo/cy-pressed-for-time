import { describe, it, expect } from 'vitest';
import { applyOverrides, validateConfig } from './config';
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

  it('rejects a missing concurrency with a readable error', () => {
    expect(() => validateConfig({ specs: 'x', pool: [{ name: 'a', env: {} }] })).toThrow(
      /concurrency/,
    );
  });

  it('defaults the pool to a single "default" instance when omitted', () => {
    const result = validateConfig({ concurrency: 4, specs: 'x' });
    expect(result.pool).toEqual([{ name: 'default', env: {} }]);
  });

  it('rejects an explicitly empty pool', () => {
    expect(() => validateConfig({ concurrency: 1, specs: 'x', pool: [] })).toThrow(/pool/);
  });

  it('rejects non-string env values', () => {
    expect(() =>
      validateConfig({ concurrency: 1, specs: 'x', pool: [{ name: 'a', env: { PORT: 8080 } }] }),
    ).toThrow();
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
