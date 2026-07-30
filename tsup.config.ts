import { copyFile } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts', 'src/worker.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node18',
  outExtension({ format }) {
    return { js: format === 'cjs' ? '.cjs' : '.js' };
  },
  // The live mocha reporter is copied verbatim rather than bundled: Cypress `require()`s
  // it as CommonJS, and a bundled `export default` would land under `.default` where
  // mocha won't find the constructor. It has no imports, so there is nothing to bundle.
  async onSuccess() {
    await copyFile('src/reporter.cjs', 'dist/reporter.cjs');
  },
});
