import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: { index: 'src/index.ts', sdk: 'src/sdk/index.ts' },
    tsconfig: 'tsconfig.build.json',
    dts: {
      generator: 'tsgo',
    },
    exports: { devExports: 'development' },
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
    setupFiles: ['tests/setup.ts'],
  },
});
