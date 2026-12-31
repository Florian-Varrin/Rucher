import { defineConfig } from 'vite-plus';
import { PATIENCE_MS } from '../system/tests/patience.ts';

export default defineConfig({
  pack: {
    // The Grok worker and hook command are run as processes of their own.
    entry: {
      cli: 'src/cli.ts',
      'grok-worker': '../harness-grok-build/src/worker.ts',
      'grok-hook': '../harness-grok-build/src/hook.ts',
    },
    dts: false,
    // The private packages ship inside the CLI; protocol and carnet are published on their own.
    // Subpaths too: a bundled copy of @rucher/protocol/node would bring its own error classes.
    noExternal: [/^@rucher\/(?!(?:protocol|carnet)(?:\/|$))/],
  },
  test: {
    globalSetup: ['../system/tests/temp-root.ts'],
    setupFiles: ['tests/setup.ts', 'tests/mock-machine.ts'],
    // Tests start the CLI as processes of their own, slow to start on a loaded machine.
    testTimeout: 60_000,
    expect: { poll: { timeout: PATIENCE_MS } },
  },
});
