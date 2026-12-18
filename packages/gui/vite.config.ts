import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [vue()],
  server: { host: '127.0.0.1' },
  test: { environment: 'node', globalSetup: ['../system/tests/temp-root.ts'] },
});
