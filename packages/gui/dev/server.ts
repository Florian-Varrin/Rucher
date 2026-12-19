import { mkdtempSync, rmSync } from 'node:fs';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { WebSocketServer } from 'ws';
import { createLineDecoder } from '@rucher/protocol';
import { type RunningServer, startServer } from '@rucher/server';
import { scriptedHarness, scriptedHistory, type Transcripts } from './harness.ts';
import { seed, seedServerSession } from './seed.ts';

// The Rucher server on a throwaway home, seeded, with a WebSocket on 127.0.0.1 that relays each
// message to its socket: the browser cannot reach a Unix socket, and the real server opens no port.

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

  const loopback = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
  const listener = new WebSocketServer({
    host: '127.0.0.1',
    port: Number(values.port),
    verifyClient: ({ origin }: { origin: string }) => loopback.test(origin),
  });
  wss = listener;
  listener.on('connection', (ws) => {
    const socket = connect(running.socketPath);
    const decoder = createLineDecoder();
    socket.on('data', (chunk: Buffer) => {
      for (const line of decoder.push(chunk)) ws.send(line);
    });
    socket.on('close', () => ws.close());
    socket.on('error', () => ws.close());
    ws.on('message', (data: Buffer) => socket.write(`${data.toString()}\n`));
    ws.on('close', () => socket.end());
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('listening', resolve);
    listener.once('error', reject);
  });
  const { port } = listener.address() as AddressInfo;
  console.log(JSON.stringify({ ws: `ws://127.0.0.1:${port}`, home: root }));
} catch (error) {
  console.error(error);
  await shutdown(1);
}
