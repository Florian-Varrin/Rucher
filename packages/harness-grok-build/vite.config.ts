import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    // The worker and the hook command are their own entries: each is run as a process.
    entry: { index: 'src/index.ts', worker: 'src/worker.ts', hook: 'src/hook.ts' },
    tsconfig: 'tsconfig.build.json',
    dts: {
      generator: 'tsgo',
    },
    exports: { devExports: 'development', exclude: ['worker', 'hook'] },
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
    // Real processes: seconds under load.
    testTimeout: 60_000,
  },
});
