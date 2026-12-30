import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: { cli: 'src/cli.ts' },
    dts: false,
    // The private packages ship inside the CLI; protocol and carnet are published on their own.
    // Subpaths too: a bundled copy of @rucher/protocol/node would bring its own error classes.
    noExternal: [/^@rucher\/(?!(?:protocol|carnet)(?:\/|$))/],
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
    setupFiles: ['tests/setup.ts', 'tests/mock-machine.ts'],
  },
});
