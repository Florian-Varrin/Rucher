import vue from '@vitejs/plugin-vue';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite-plus';

// The bundled fonts' license asks that its text goes with every copy.
const fontLicenses: Plugin = {
  name: 'font-licenses',
  generateBundle() {
    for (const font of ['inter', 'jetbrains-mono']) {
      const path = join(import.meta.dirname, 'node_modules/@fontsource-variable', font, 'LICENSE');
      this.emitFile({
        type: 'asset',
        fileName: `licenses/${font}.txt`,
        source: readFileSync(path, 'utf8'),
      });
    }
  },
};

export default defineConfig({
  plugins: [vue(), fontLicenses],
  clearScreen: false,
  server: { host: '127.0.0.1' },
  test: { environment: 'node', globalSetup: ['../system/tests/temp-root.ts'] },
});
