import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { WebSocketServer } from 'ws';
import { harnessDialect, registerHarness, registerInterface } from '@rucher/core';
import type { Harness } from '@rucher/protocol';
import { claudeCode } from '@rucher/harness-claude-code';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from './harness.ts';
import { graphScript, seedGraph } from './graph-path.ts';
import { startRelay } from './relay.ts';
import { mockupScript } from './mockup.ts';
import { fakeMachine } from './machine.ts';
import { seed, seedMockup, seedServerSession } from './seed.ts';

// The Rucher server on a throwaway home, seeded, behind the WebSocket relay. SIGUSR2 restarts the
// server on the same home; SIGUSR1 cuts every client's connection. --mockup seeds the state of the
// GUI's mockup instead, --graph the plan `graph-keys.ts` plays. --second missing|offline|ready adds
// a second harness in that state. The machine is made up: edit machine.json in the home to change it,
// or the file --machine names.

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '0' },
    mockup: { type: 'boolean', default: false },
    graph: { type: 'boolean', default: false },
    second: { type: 'string' },
    machine: { type: 'string' },
  },
});

const root = mkdtempSync(join(tmpdir(), 'rucher-gui-'));
let server: RunningServer | undefined;
let wss: WebSocketServer | undefined;

let closing = false;
async function shutdown(code: number): Promise<void> {
  if (closing) return;
  closing = true;
  for (const ws of wss?.clients ?? []) ws.terminate();
  wss?.close();
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
  process.exit(code);
}
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

registerInterface(claudeCode);
// It is driven with Claude Code's tool names.
registerHarness({ ...harnessDialect(), id: 'grok-build', displayName: 'Grok Build' });

const SECOND_REFUSALS: Record<string, string | undefined> = {
  missing: 'Grok Build is not installed',
  offline: 'no account is connected',
  ready: undefined,
};

// A second harness whose account takes one model and one effort.
function secondHarness(transcripts: Transcripts, state: string): Harness {
  const scripted = scriptedHarness({ transcripts, stepMs: 250, models: ['scripted-2'] });
  return {
    ...scripted,
    id: 'grok-build',
    history: scriptedHistory(transcripts),
    capabilities: { ...scripted.capabilities, compactFocus: false, effort: () => ['high'] },
    unusable: () => Promise.resolve(SECOND_REFUSALS[state]),
  };
}

try {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  if (!values.mockup) seed(env, root);
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(
    join(root, 'config', 'config.json'),
    JSON.stringify({ sessions: { promptSuggestions: true } }),
  );
  const transcripts: Transcripts = new Map();
  const script = values.graph ? graphScript(root) : values.mockup ? mockupScript(root) : undefined;
  const machine = fakeMachine(values.machine ?? join(root, 'machine.json'));
  const start = () =>
    startServer({
      env,
      machine,
      version: '0.0.0-dev',
      harness: () =>
        scriptedHarness({
          transcripts,
          stepMs: 250,
          ...(script ? { script } : {}),
          ...(values.graph ? { models: ['scripted', 'scripted-large'] } : {}),
        }),
      history: scriptedHistory(transcripts),
      ...(values.second
        ? { otherHarnesses: () => [secondHarness(transcripts, values.second!)] }
        : {}),
      idleMinutes: 0,
    });
  const running = await start();
  server = running;
  const cut = () => wss?.clients.forEach((ws) => ws.terminate());
  process.on('SIGUSR1', cut);
  process.on('SIGUSR2', () => {
    void (async () => {
      cut();
      await server?.stop();
      server = await start();
    })().catch((error) => {
      console.error(error);
      void shutdown(1);
    });
  });
  if (values.graph) await seedGraph(running.socketPath, root);
  else await (values.mockup ? seedMockup : seedServerSession)(env, running.socketPath, root);

  const relay = await startRelay(running.socketPath, Number(values.port));
  wss = relay.wss;
  console.log(JSON.stringify({ ws: relay.url, home: root }));
} catch (error) {
  console.error(error);
  await shutdown(1);
}
