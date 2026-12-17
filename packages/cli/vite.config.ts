import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: { cli: 'src/cli.ts' },
    dts: false,
    // The private packages ship inside the CLI; protocol and carnet are published on their own.
    noExternal: [/^@rucher\/(?!protocol$|carnet$)/],
  },
  test: {
    setupFiles: ['tests/setup.ts'],
  },
});
