import { describe, it, expect } from 'vitest';
import { defineConfig } from './index';

describe('defineConfig', () => {
  it('returns the config object unchanged', () => {
    const config = {
      concurrency: 2,
      specs: 'cypress/e2e/**/*.cy.ts',
      pool: [{ name: 'a', env: {} }],
    };
    expect(defineConfig(config)).toBe(config);
  });
});
