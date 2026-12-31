import { defineConfig } from 'vite-plus';
import { PATIENCE_MS } from '../system/tests/patience.ts';

export default defineConfig({
  pack: {
    entry: { index: 'src/index.ts' },
    tsconfig: 'tsconfig.build.json',
    dts: {
      generator: 'tsgo',
    },
    // No exports option: it would write a publishConfig into this private package.
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
    setupFiles: ['tests/setup.ts', 'tests/mocks.ts'],
    // Real servers and Git runs: many seconds under load.
    testTimeout: 60_000,
    expect: { poll: { timeout: PATIENCE_MS } },
  },
});
