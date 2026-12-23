import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { stopGroup } from './group.ts';

// The GUI for one agent: the seeded dev server and Vite, each on a free port, so worktrees never
// share a server. Prints the URLs, then runs until stopped.

const gui = join(dirname(fileURLToPath(import.meta.url)), '..');
const children: ChildProcess[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

function start(command: string, args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
  const child = spawn(command, args, {
    cwd: gui,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
    detached: true,
  });
  children.push(child);
  child.once('exit', (code) => {
    if (!stopping) {
      console.error(`${command} ${args[0]} exited (${code})`);
      void stop(1);
    }
  });
  return child;
}

function firstLine(child: ChildProcess): Promise<string> {
  return new Promise((resolve) => {
    createInterface({ input: child.stdout! }).once('line', resolve);
  });
}

async function waitForHttp(url: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Vite did not answer on ${url}`);
}

let stopping = false;
async function stop(code = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once('exit', () => resolve());
          stopGroup(child);
        }),
    ),
  );
  process.exit(code);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('SIGHUP', () => void stop());
// Restarts the dev server on its home, clients and Vite left running.
let restart = () => {};
process.on('SIGUSR2', () => restart());

const [serverPort, vitePort] = [await freePort(), await freePort()];
const server = start(process.execPath, [
  'dev/server.ts',
  '--port',
  String(serverPort),
  ...process.argv.slice(2),
]);
const { ws, home } = JSON.parse(await firstLine(server)) as { ws: string; home: string };
restart = () => void server.kill('SIGUSR2');
const vite = start(
  join(gui, 'node_modules', '.bin', 'vp'),
  ['dev', '--port', String(vitePort), '--strictPort'],
  { VITE_RUCHER_WS: ws },
);
vite.stdout!.resume();
const url = `http://127.0.0.1:${vitePort}/`;
await waitForHttp(url);
console.log(`seeded: ${url}\nmocked: ${url}?mock\nserver: ${ws}\nhome: ${home}`);
