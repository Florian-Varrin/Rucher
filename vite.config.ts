import { defineConfig } from 'vite-plus';

export default defineConfig({
  staged: {
    '*': 'vp check --fix',
  },
  fmt: { singleQuote: true },
  lint: {
    jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
    rules: {
      'vite-plus/prefer-vite-plus-imports': 'error',
      // `then` is a field of kind definitions, never awaited.
      'unicorn/no-thenable': 'off',
    },
    options: { typeAware: true, typeCheck: true },
  },
  run: {
    cache: true,
  },
});
