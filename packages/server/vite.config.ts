import { defineConfig } from 'vite-plus';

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
    setupFiles: ['tests/setup.ts'],
    // Real servers and Git runs: several seconds under load.
    testTimeout: 20_000,
  },
});
