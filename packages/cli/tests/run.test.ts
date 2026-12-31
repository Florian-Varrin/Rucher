import { type ChildProcess, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandsDirectory } from '@rucher/system';
import { afterEach, expect, test } from 'vite-plus/test';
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
const owner = { session: 'session-1', agent: 7 };

const servers: HeavyCommands[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

async function until(test: () => unknown, what = 'it'): Promise<void> {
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

function setup({ free = true, home = mkdtempSync(join(tmpdir(), 'run-')) } = {}) {
  const room = new FakeRoom(free);
  const journal: string[] = [];
  const ended: EndedCommand[] = [];
  const tracked: { mark: string; pid: number }[] = [];
  const running = { marks: [] as string[] };
  const env = { RUCHER_HOME: home, PATH: process.env.PATH };
  const server = new HeavyCommands({
    env,
    room,
    machine: {
      onReading: () => () => undefined,
      commands: () => running.marks.map((mark) => ({ mark })),
      usage: () => [],
      trackCommand: (_owner: unknown, mark: string, pid: number) => tracked.push({ mark, pid }),
    } as unknown as HeavyCommandsOptions['machine'],
    journal: {
      ask: (_owner, command, points) => journal.push(`ask ${command} ${points}`),
      start: (id) => journal.push(`start ${id}`),
      end: (id, { exitCode }) => journal.push(`end ${id} ${exitCode}`),
      open: () => [],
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
  return { home, env, room, journal, ended, tracked, running, server };
}

function start(args: string[], env: NodeJS.ProcessEnv, options: { cwd?: string } = {}) {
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

test('the command waits for its points, then runs as if alone: input, outputs, folder, code', async () => {
  const { env, room, server, journal, ended, tracked, home } = setup({ free: false });
  const started = { ...env, ...server.open(owner).env };
  const script =
    'cat; pwd; echo problem >&2; echo "$RUCHER_COMMAND_MARK"; until [ -e "$1" ]; do sleep 0.02; done; exit 7';
  const go = join(home, 'go');
  const run = start(['run', '--', 'sh', '-c', script, '--help', go], started, { cwd: home });
  run.child.stdin.end('typed\n');
  await until(() => run.said.err.includes('waiting for 4 points: the room is full'), 'the wait');
  expect(run.said.out).toBe('');
  expect(server.busy(owner)).toBe(true);
  const [ticket] = room.asked;
  room.starts.get(ticket!.key)!();
  await until(() => tracked.length > 0, 'its processes followed');
  writeFileSync(go, '');
  expect(await run.end).toEqual({ code: 7, signal: null });
  const mark = ticket!.key.split('/')[1]!;
  expect(run.said.out).toBe(`typed\n${home}\n${mark}\n`);
  expect(run.said.err).toContain('problem\n');
  await until(() => room.left.length > 0, 'the return of the points');
  expect(room.left).toEqual([ticket!.key]);
  expect(tracked.map(({ mark }) => mark)).toEqual([mark]);
  expect(journal).toEqual([
    expect.stringMatching(/^ask sh -c '.*' --help .* 4$/),
    'start 1',
    'end 1 7',
  ]);
  expect(ended).toMatchObject([{ owner, exitCode: 7 }]);
  expect(server.busy(owner)).toBe(false);
});

test('with room it says nothing of its own, and takes the points of its entry', async () => {
  const { env, room, server, home } = setup();
  const { env: given } = server.open(owner);
  writeFileSync(join(home, 'pnpm'), '#!/bin/sh\necho "built $1 $A"\n');
  chmodSync(join(home, 'pnpm'), 0o755);
  const run = start(['run', '--', 'A=1', 'pnpm', 'build'], {
    ...env,
    ...given,
    PATH: `${home}:${given.PATH}`,
  });
  expect(await run.end).toEqual({ code: 0, signal: null });
  expect(run.said).toEqual({ out: 'built build 1\n', err: '' });
  expect(room.asked).toMatchObject([{ points: 2 }]);
});

test('a rucher run inside another reserves nothing', async () => {
  const { env, room, server } = setup();
  // Found by its name, through the folder the conversation is given.
  const run = start(['run', '--', 'sh', '-c', 'rucher run -- sh -c "exit 5"'], {
    ...env,
    ...server.open(owner).env,
  });
  expect(await run.end).toEqual({ code: 5, signal: null });
  expect(run.said.err).toBe('');
  expect(room.asked).toHaveLength(1);
});

test('with no server, or one that does not answer, it starts at once and says so', async () => {
  const { env, server, room } = setup();
  const alone = start(['run', '--', 'sh', '-c', 'exit 3'], env);
  expect(await alone.end).toEqual({ code: 3, signal: null });
  expect(alone.said.err).toContain('no server to ask here');
  const opened = server.open(owner);
  server.stop();
  const dead = start(['run', '--', 'sh', '-c', 'echo ran'], { ...env, ...opened.env });
  expect(await dead.end).toEqual({ code: 0, signal: null });
  expect(dead.said).toMatchObject({ out: 'ran\n' });
  expect(dead.said.err).toContain('no server answers');
  expect(room.asked).toEqual([]);
  expect(readdirSync(opened.commands.writable)).toEqual([]);
}, 20_000);

test('a waiting command goes with its conversation, and never starts', async () => {
  const { env, room, server, home, ended } = setup({ free: false });
  const mark = join(home, 'ran');
  const run = start(['run', '--', 'touch', mark], { ...env, ...server.open(owner).env });
  await until(() => room.asked.length > 0, 'the request');
  server.close(owner);
  expect(await run.end).toEqual({ code: 1, signal: null });
  expect(run.said.err).toContain('the command does not start');
  expect(room.left).toEqual([room.asked[0]!.key]);
  expect(existsSync(mark)).toBe(false);
  expect(ended).toEqual([]);
});

test('a running command gives its points back when its conversation stops', async () => {
  const { env, room, server } = setup();
  const run = start(['run', '--', 'sleep', '30'], { ...env, ...server.open(owner).env });
  await until(() => room.asked.length > 0, 'the start');
  server.close(owner);
  expect(room.left).toHaveLength(1);
  run.child.kill('SIGTERM');
  expect(await run.end).toMatchObject({ signal: 'SIGTERM' });
});

test('a signal ends the command, and it ends by it', async () => {
  const { env, tracked, server, ended } = setup();
  const script = 'trap "echo told; exit 9" TERM; echo ready; while :; do sleep 0.05; done';
  const run = start(['run', '--', 'sh', '-c', script], { ...env, ...server.open(owner).env });
  await until(() => run.said.out.includes('ready') && tracked.length > 0, 'the start');
  run.child.kill('SIGTERM');
  expect(await run.end).toEqual({ code: 9, signal: null });
  expect(run.said.out).toContain('told');
  const killed = start(['run', '--', 'sh', '-c', 'kill -KILL $$'], {
    ...env,
    ...server.open(owner).env,
  });
  expect(await killed.end).toEqual({ code: null, signal: 'SIGKILL' });
  await until(() => ended.length === 2, 'both ends');
  expect(ended.map(({ exitCode }) => exitCode)).toEqual([9, null]);
}, 20_000);

test('a later server finds what a running command holds, and one killed is seen gone', async () => {
  const first = setup();
  const opened = first.server.open(owner);
  const run = start(['run', '--', 'sh', '-c', 'read line; exit 4'], {
    ...first.env,
    ...opened.env,
  });
  await until(() => first.tracked.length > 0, 'the start');
  first.server.stop();
  const second = setup({ home: first.home });
  expect(second.room.kept).toMatchObject([
    { key: first.room.asked[0]!.key, owner, points: 4, command: first.room.asked[0]!.command },
  ]);
  expect(second.server.busy(owner)).toBe(true);
  await until(() => second.tracked.length > 0, 'its processes followed again');
  // A conversation taken up again keeps it.
  second.server.open(owner);
  run.child.stdin.end('\n');
  expect(await run.end).toEqual({ code: 4, signal: null });
  await until(() => second.room.left.length === 1, 'the return of the points');

  const lost = start(['run', '--', 'sleep', '30'], { ...second.env, ...opened.env });
  await until(() => second.tracked.length > 1, 'the next start');
  const { mark } = second.tracked[1]!;
  second.running.marks.push(mark);
  lost.child.kill('SIGKILL');
  await new Promise((resolve) => setTimeout(resolve, 3500));
  // What it started still runs, seen by its mark.
  expect(second.room.left).toHaveLength(1);
  second.running.marks.pop();
  await until(() => second.room.left.some((key) => key.endsWith(mark)), 'the return of its points');
}, 30_000);

test('what waited for a server that is gone never starts, even beside a command that runs', async () => {
  const first = setup();
  const env = { ...first.env, ...first.server.open(owner).env };
  start(['run', '--', 'sleep', '30'], env);
  await until(() => first.tracked.length > 0, 'the start');
  first.room.free = false;
  const mark = join(first.home, 'ran');
  const waiting = start(['run', '--', 'touch', mark], env);
  await until(() => waiting.said.err.includes('waiting for'), 'the wait');
  first.server.stop();
  const second = setup({ home: first.home });
  expect(await waiting.end).toEqual({ code: 1, signal: null });
  expect(second.room.kept).toHaveLength(1);
  expect(second.room.asked).toEqual([]);
  expect(existsSync(mark)).toBe(false);
}, 20_000);

test('a conversation left with nothing running is cleared by the next server', () => {
  const { home, env, server } = setup();
  server.open(owner);
  server.stop();
  setup({ home });
  expect(readdirSync(commandsDirectory(env))).toEqual([]);
});

test('what a conversation writes itself gives it nothing but a request', async () => {
  const { room, server, home } = setup();
  const { commands } = server.open(owner);
  const other = join(home, 'other');
  writeFileSync(other, 'kept');
  const id = '00000000-0000-4000-8000-000000000001';
  writeFileSync(
    join(commands.writable, `${id}.json`),
    JSON.stringify({ state: 'asking', command: 'x', beat: 1, note: '../../../../other', pid: 1 }),
  );
  writeFileSync(join(commands.writable, `${id.replace('1', '2')}.json`), '{"state":"granted"}');
  writeFileSync(join(commands.writable, '..json'), '{}');
  await until(() => room.asked.length > 0, 'the request');
  expect(room.asked).toMatchObject([{ owner, points: 4, command: 'x' }]);
  expect(readFileSync(other, 'utf8')).toBe('kept');
});

test('around what an adapter runs, only a noted command reserves', async () => {
  const { env, room, server } = setup();
  const opened = server.open(owner);
  const given = { ...env, ...opened.env };
  const command = `printf 'a b' && exit 6`;
  server.note(owner, command);
  const line = `true && eval 'printf '"'"'a b'"'"' && exit 6' < /dev/null && pwd`;
  const other = start(['run', '--noted', '--', 'sh', '-c', 'echo other'], given);
  expect(await other.end).toMatchObject({ code: 0 });
  expect(other.said).toEqual({ out: 'other\n', err: '' });
  expect(room.asked).toEqual([]);
  const noted = start(['run', '--noted', '--', 'sh', '-c', line], given);
  expect(await noted.end).toEqual({ code: 6, signal: null });
  expect(noted.said).toEqual({ out: 'a b', err: '' });
  expect(room.asked).toMatchObject([{ command }]);
  expect(readdirSync(opened.commands.notes)).toEqual([]);
});

test('a command that does not exist, or none at all, fails as a shell would', async () => {
  const { env } = setup();
  const missing = start(['run', '--', 'no-such-program'], env);
  expect(await missing.end).toMatchObject({ code: 127 });
  expect(missing.said.err).toContain('no-such-program: command not found');
  for (const args of [['run'], ['run', '--'], ['run', 'ls']]) {
    const bare = start(args, env);
    expect(await bare.end).toMatchObject({ code: 2 });
    expect(bare.said.err).toContain('usage: rucher run -- <command>');
  }
}, 20_000);
