import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { WebSocketServer } from 'ws';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from './harness.ts';
import { startRelay } from './relay.ts';
import { seed, seedServerSession } from './seed.ts';

// The Rucher server on a throwaway home, seeded, behind the WebSocket relay.

const { values } = parseArgs({ options: { port: { type: 'string', default: '0' } } });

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

try {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  seed(env, root);
  const transcripts: Transcripts = new Map();
  const running = await startServer({
    env,
    version: '0.0.0-dev',
    harness: () => scriptedHarness({ transcripts, stepMs: 250 }),
    history: scriptedHistory(transcripts),
    idleMinutes: 0,
  });
  server = running;
  await seedServerSession(env, running.socketPath, root);

  const relay = await startRelay(running.socketPath, Number(values.port));
  wss = relay.wss;
  console.log(JSON.stringify({ ws: relay.url, home: root }));
} catch (error) {
  console.error(error);
  await shutdown(1);
}
