import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vite-plus/test';
import {
  type CommandRoom,
  type EndedCommand,
  HeavyCommands,
  type HeavyCommandsOptions,
  type HeavyTicket,
} from '../../server/src/heavy-commands.ts';

const CLI = [
  process.execPath,
  '--experimental-transform-types',
  '--conditions=development',
  '--no-warnings',
  fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
];
export const owner = { session: 'session-1', agent: 7 };

const servers: HeavyCommands[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

export async function until(test: () => unknown, what = 'it'): Promise<void> {
  for (let tries = 0; tries < 400; tries++) {
    if (test()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${what} did not happen`);
}

// Gives points only when told to.
class FakeRoom implements CommandRoom {
  readonly asked: HeavyTicket[] = [];
  readonly kept: HeavyTicket[] = [];
  readonly left: string[] = [];
  readonly starts = new Map<string, () => void>();
  constructor(public free: boolean) {}
  ask(ticket: HeavyTicket, on: { start(): void; held(reason: string): void }): void {
    this.asked.push(ticket);
    this.starts.set(ticket.key, () => on.start());
    if (this.free) on.start();
    else on.held('the room is full');
  }
  keep(ticket: HeavyTicket): void {
    this.kept.push(ticket);
  }
  leave(key: string): void {
    this.left.push(key);
  }
}

export function setup({ free = true, home = mkdtempSync(join(tmpdir(), 'run-')) } = {}) {
  const room = new FakeRoom(free);
  const journal: string[] = [];
  const tested: string[] = [];
  const ended: EndedCommand[] = [];
  const tracked: { mark: string; pid: number }[] = [];
  const running = { marks: [] as string[] };
  const env = {
    RUCHER_HOME: home,
    PATH: process.env.PATH,
    // Shared by the starts of a test run: without it each one compiles the CLI again.
    NODE_COMPILE_CACHE: join(tmpdir(), 'compile-cache'),
  };
  const server = new HeavyCommands({
    env,
    room,
    machine: {
      onReading: () => () => undefined,
      reading: () => undefined,
      commands: () => running.marks.map((mark) => ({ mark })),
      usage: () => [],
      trackCommand: (_owner: unknown, mark: string, pid: number) => tracked.push({ mark, pid }),
    } as unknown as HeavyCommandsOptions['machine'],
    journal: {
      ask: (_owner, command, points) => journal.push(`ask ${command} ${points}`),
      start: (id) => journal.push(`start ${id}`),
      end: (id, { exitCode }) => journal.push(`end ${id} ${exitCode}`),
      open: () => [],
      code: () => {},
    },
    code: (_owner, _command, folder) => {
      tested.push(folder);
      return Promise.resolve('tree');
    },
    heavy: () => [{ command: 'pnpm build', points: 2 }],
    rucher: CLI,
    ended: (command) => ended.push(command),
    frozen: () => false,
    log: (line) => journal.push(line),
    pollMs: 25,
    silentMs: 3000,
  });
  servers.push(server);
  return { home, env, room, journal, ended, tracked, running, server, tested };
}

export function start(args: string[], env: NodeJS.ProcessEnv, options: { cwd?: string } = {}) {
  const [program, ...rest] = [...CLI, ...args];
  const child = spawn(program!, rest, { env, stdio: ['pipe', 'pipe', 'pipe'], ...options });
  children.push(child);
  const said = { out: '', err: '' };
  child.stdout.on('data', (data) => (said.out += data));
  child.stderr.on('data', (data) => (said.err += data));
  const end = new Promise<{ code: number | null; signal: string | null }>((resolve) =>
    child.on('close', (code, signal) => resolve({ code, signal })),
  );
  return { child, said, end };
}
