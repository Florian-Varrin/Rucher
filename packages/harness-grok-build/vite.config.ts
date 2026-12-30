import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    // The worker is its own entry: it is run as a process.
    entry: { index: 'src/index.ts', worker: 'src/worker.ts' },
    tsconfig: 'tsconfig.build.json',
    dts: {
      generator: 'tsgo',
    },
    exports: { devExports: 'development', exclude: ['worker'] },
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
  },
});
