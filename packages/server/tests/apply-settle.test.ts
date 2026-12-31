import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { connectOrSpawn } from '@rucher/protocol/node';
import {
  git,
  type Fixture,
  makeFixture,
  mark,
  put,
  read,
  SESSION,
} from '../../core/tests/apply-fixture.ts';
import { startServer } from '../src/index.ts';
import { fakeHarness } from './fake-harness.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function fixture() {
  const f = makeFixture(['api'], undefined, true);
  cleanups.push(() => f.dispose());
  return f;
}

async function serve(f: Fixture, applyPollMs?: number) {
  const socketPath = join(f.root, 'run', 'server.sock');
  const server = await startServer({
    env: f.env,
    version: '0.0.0-test',
    harness: () => fakeHarness(),
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath,
    idleMinutes: 0,
    ...(applyPollMs === undefined ? {} : { applyPollMs }),
    log: { path: join(f.root, 'server.log'), write: () => undefined },
  });
  const client = await connectOrSpawn({ socketPath, clientInfo: { name: 'test' } });
  cleanups.unshift(async () => {
    client.close();
    await server.stop();
  });
  return client;
}

const stateOf = (f: Fixture, name: string) => {
  const carnet = f.store.workspace('shop');
  return carnet.applies.ofAgent(carnet.agents.get(SESSION, name)!.id).at(-1)?.state;
};

const soon = { timeout: 10_000 };

test('a refused commit runs what was queued during it', async () => {
  const f = fixture();
  put(f.agent('one'), 'new-one', '1\n');
  put(f.agent('two'), 'new-two', '2\n');
  expect(await f.apply('one')).toMatchObject({ state: 'applied' });
  const hook = join(f.repo, '.git/hooks/pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\ntouch .git/hooked\nwhile [ -d .git ] && [ ! -e .git/go ]; do sleep 0.05; done\nexit 1\n',
  );
  chmodSync(hook, 0o755);
  f.handIn('two');
  const client = await serve(f);

  const commit = client.request('apply.commit', { session: SESSION, agents: ['one'] });
  const refused = expect(commit).rejects.toThrow();
  await vi.waitFor(() => expect(read(f.repo, '.git/hooked')).toBe(''), soon);
  await client.request('apply.enqueue', { session: SESSION, agents: ['two'] });
  expect(stateOf(f, 'two')).toBe('queued');
  writeFileSync(join(f.repo, '.git/go'), '');
  await refused;

  await vi.waitFor(() => expect(stateOf(f, 'two')).toBe('applied'), soon);
});

test('the timer tries again what nothing else calls for', async () => {
  const f = fixture();
  mark(f.agent('one'), 'mod.txt', 3, 'ONE');
  const merge = join(f.repo, '.git/MERGE_HEAD');
  writeFileSync(merge, git(f.repo, 'rev-parse', 'HEAD'));
  expect(await f.apply('one')).toMatchObject({ state: 'blocked' });
  await serve(f, 100);

  rmSync(merge);

  await vi.waitFor(() => expect(stateOf(f, 'one')).toBe('applied'), soon);
});
