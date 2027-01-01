import { chmodSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { owner, setup, start, until } from './run-helpers.ts';

test('the command waits for its points, then runs as if alone: input, outputs, folder, code', async () => {
  const { env, room, server, journal, ended, tracked, home, tested } = setup({ free: false });
  const started = { ...env, ...server.open(owner).env };
  const script =
    'cat; pwd; echo problem >&2; echo "$RUCHER_COMMAND_MARK"; until [ -e "$1" ]; do sleep 0.02; done; exit 7';
  const go = join(home, 'go');
  const run = start(['run', '--', 'sh', '-c', script, '--help', go], started, { cwd: home });
  run.child.stdin.end('typed\n');
  await until(() => run.said.err.includes('waiting for room: the room is full'), 'the wait');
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
  // At its start and at its end, from where it runs.
  expect(tested).toEqual([home, home]);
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
