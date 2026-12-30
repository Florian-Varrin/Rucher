import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  files,
  type Fixture,
  indexBytes,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
  status,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const child = fileURLToPath(new URL('./apply-crash-child.ts', import.meta.url));

async function serverStart(f: Fixture) {
  const socketPath = join(f.root, 'run', 'server.sock');
  const server = await startServer({
    env: f.env,
    version: '0.0.0-test',
    harness: () => fakeHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath,
    idleMinutes: 0,
    log: { path: join(f.root, 'server.log'), write: () => undefined },
  });
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'test' } });
  cleanups.unshift(async () => {
    client.close();
    await server.stop();
  });
  return client;
}

/** `one` blocked: on a line the user changed, or by a failing check. */
async function blocked(cause: 'conflict' | 'check') {
  const f = makeFixture(['api'], undefined, true);
  cleanups.push(() => f.dispose());
  f.byHand();
  const space = f.agent('one');
  mark(space, 'mod.txt', 3, 'ONE');
  put(space, 'new-one', '1\n');
  mark(f.repo, 'mod.txt', cause === 'conflict' ? 3 : 30, 'USER');
  if (cause === 'check') f.check('false');
  const carnet = f.store.workspace('shop');
  carnet.agents.setHarnessRef(carnet.agents.get(SESSION, 'one')!.id, 'ref-one');
  const clean = { files: files(f.repo), index: indexBytes(f.repo), status: status(f.repo) };
  const done = await f.apply('one');
  expect(done).toMatchObject({ state: 'blocked', blocked: [{ cause }] });
  const unchanged = () => {
    expect(files(f.repo)).toEqual(clean.files);
    expect(indexBytes(f.repo).equals(clean.index)).toBe(true);
    expect(status(f.repo)).toBe(clean.status);
  };
  return { f, space, carnet, id: done!.id, unchanged };
}

/** Carries the choice out in another process, which the wrapped git kills. */
function killedChoice(f: Fixture, choice: string, script: string): void {
  f.wrapGit(script);
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-transform-types',
      '--conditions=development',
      child,
      'resolve',
      SESSION,
      'one',
      choice,
    ],
    { env: f.env, encoding: 'utf8' },
  );
  f.env.PATH = process.env.PATH;
  expect(run.signal).toBe('SIGKILL');
}

const killOn = (command: string, real: string) =>
  `case " $* " in *" ${command}"*) ${real}; kill -9 $PPID; exit 1;; esac`;

test('a client chooses with its reply, or with apply.resolve', async () => {
  const { f, carnet, id, unchanged } = await blocked('conflict');
  const client = await serverStart(f);
  const { items } = await client.request('pending.list', { session: SESSION });
  const item = items.find((entry) => entry.agent === 'one')!;

  const { line } = await client.request('pending.reply', {
    session: SESSION,
    item: item.id,
    option: 'apply:cancel',
  });

  expect(line).toMatchObject({ text: 'Cancel the apply → one', state: 'done' });
  expect(carnet.applies.get(id)!.state).toBe('cancelled');
  unchanged();
  await expect(
    client.request('apply.resolve', { session: SESSION, agent: 'one', choice: 'cancel' }),
  ).rejects.toMatchObject({ message: expect.stringContaining('does not take cancel') });
});

test('a reply that applies anyway names what it wrote', async () => {
  const { f } = await blocked('conflict');
  const client = await serverStart(f);
  const { items } = await client.request('pending.list', { session: SESSION });

  const { line } = await client.request('pending.reply', {
    session: SESSION,
    item: items[0]!.id,
    option: 'apply:apply-anyway',
  });

  expect(line!.text).toBe('Apply anyway → one · wrote mod.txt, new-one, with conflicts');
});

test('a send back cut while the agent is handed the conflict is sent again', async () => {
  const { f, space, carnet, id, unchanged } = await blocked('conflict');
  killedChoice(f, 'send-back', killOn('read-tree --reset', '"$REAL" "$@"'));
  expect(carnet.applies.get(id)!.state).toBe('blocked');

  const client = await serverStart(f);
  const { entry } = await client.request('apply.resolve', {
    session: SESSION,
    agent: 'one',
    choice: 'send-back',
  });

  expect(entry.state).toBe('sent-back');
  expect(read(space, 'mod.txt')).toContain('<<<<<<<');
  unchanged();
});

test('a cancel cut while the changes are taken back is chosen again', async () => {
  const { f, carnet, id } = await blocked('check');
  const written = files(f.repo);
  killedChoice(f, 'cancel', killOn('apply --whitespace', '"$REAL" "$@" --include=mod.txt'));
  expect(files(f.repo)).not.toEqual(written);

  const client = await serverStart(f);

  expect(files(f.repo)).toEqual(written);
  expect(carnet.applies.get(id)!.state).toBe('blocked');
  await client.request('apply.resolve', { session: SESSION, agent: 'one', choice: 'cancel' });
  expect(carnet.applies.get(id)!.state).toBe('cancelled');
  expect(read(f.repo, 'mod.txt')).not.toContain('ONE');
  expect(read(f.repo, 'mod.txt')).toContain('line 30 USER');
});

test('an apply anyway cut while writing is taken back', async () => {
  const { f, carnet, id, unchanged } = await blocked('conflict');
  killedChoice(f, 'apply-anyway', killOn('apply --whitespace', '"$REAL" "$@" --include=mod.txt'));

  const client = await serverStart(f);

  unchanged();
  expect(carnet.applies.get(id)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'target' }],
  });
  const { entry } = await client.request('apply.resolve', {
    session: SESSION,
    agent: 'one',
    choice: 'retry',
  });
  expect(entry.state).toBe('queued');
  await vi.waitFor(() => expect(carnet.applies.get(id)!.blocked![0]!.cause).toBe('conflict'), {
    timeout: 10_000,
  });
  unchanged();
});
