import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerInterface } from '@rucher/core';
import { claudeCode } from '@rucher/harness-claude-code';
import { runServer } from '@rucher/server';
import { stopGroup } from './group.ts';
import { startRelay } from './relay.ts';

// The GUI on the user's Claude Code and a cloned RUCHER_HOME (dev/clone-home.ts): the server as
// `rucher server run` starts it, the relay and Vite. A real home would be migrated past the
// installed rucher.

if (!process.env.RUCHER_HOME) {
  console.error('RUCHER_HOME must name a clone made by dev/clone-home.ts');
  process.exit(1);
}

registerInterface(claudeCode);
const gui = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = await runServer({ env: process.env, version: '0.0.0-dev' });
const relay = await startRelay(server.socketPath, 0);
const vite = spawn(join(gui, 'node_modules', '.bin', 'vp'), ['dev'], {
  cwd: gui,
  env: { ...process.env, VITE_RUCHER_WS: relay.url },
  stdio: 'inherit',
  detached: true,
});

async function stop(): Promise<void> {
  stopGroup(vite);
  for (const ws of relay.wss.clients) ws.terminate();
  relay.wss.close();
  await server.stop();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('SIGHUP', () => void stop());
vite.once('exit', () => void stop());
await server.stopped;
await stop();
