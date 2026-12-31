import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commandsDirectory } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { owner, setup, start, until } from './run-helpers.ts';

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
