import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: { index: 'src/index.ts', node: 'src/node.ts' },
    dts: {
      generator: 'tsgo',
    },
    exports: {
      devExports: 'development',
      customExports: { './fixtures/*': './fixtures/*' },
    },
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
  },
});
