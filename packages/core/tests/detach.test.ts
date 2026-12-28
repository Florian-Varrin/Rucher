import { expect, test, vi } from 'vite-plus/test';
import {
  createWorkspace,
  detachHolder,
  detachTerminal,
  openCarnetStore,
  prepareServerNew,
  type ProcessProbe,
} from '../src/index.ts';
import { makeCarnet, tempDirectory, testHome } from './helpers.ts';

const ID = 'c1a2b3c4-0000-4000-8000-00000000000a';
const holder = { kind: 'interactive' as const, pid: 4242, pidStart: '100', at: '2026-01-01' };

function probe(start: () => string | null): ProcessProbe {
  return { alive: () => start() !== null, start, serverAlive: () => false };
}

function session() {
  const { carnet } = makeCarnet();
  carnet.sessions.create({ id: ID, kind: 'active', name: 'term', cwd: '/tmp' });
  return carnet;
}

test('a pid taken by another process is never signalled', async () => {
  const carnet = session();
  carnet.sessions.attach(
    ID,
    holder,
    probe(() => '100'),
  );
  const kill = vi.fn();
  const other = probe(() => '999999');
  await detachTerminal(carnet, carnet.sessions.require(ID), holder, { probe: other, kill });
  expect(kill).not.toHaveBeenCalled();
  expect(carnet.sessions.require(ID)).toMatchObject({ attachedTo: null, status: 'idle' });
});

test('a session taken by another holder meanwhile is left to it', async () => {
  const carnet = session();
  carnet.sessions.attach(
    ID,
    holder,
    probe(() => '100'),
  );
  const next = { ...holder, pid: 5555 };
  let start: string | null = '100';
  const detached = detachTerminal(carnet, carnet.sessions.require(ID), holder, {
    probe: probe(() => start),
    kill: () => {
      start = null;
      carnet.sessions.attach(
        ID,
        next,
        probe(() => null),
      );
    },
  });
  await expect(detached).rejects.toThrow('Session term is now held by process 5555');
  expect(carnet.sessions.require(ID)).toMatchObject({ attachedTo: next, status: 'running' });
});

test('Windows is refused before any signal', async () => {
  const carnet = session();
  carnet.sessions.attach(
    ID,
    holder,
    probe(() => '100'),
  );
  const kill = vi.fn();
  await expect(
    detachTerminal(carnet, carnet.sessions.require(ID), holder, { kill, platform: 'win32' }),
  ).rejects.toMatchObject({ code: 'DETACH_REFUSED' });
  expect(kill).not.toHaveBeenCalled();
});

test('a harness Rucher did not open is not detached', () => {
  const carnet = session();
  const running = { ...carnet.sessions.require(ID), harnessPid: 4242, status: 'running' as const };
  expect(() =>
    detachHolder(
      running,
      probe(() => '100'),
    ),
  ).toThrow('was not opened by Rucher');
});

test('a harness its wrapper left running keeps the session, and is not signalled', async () => {
  const carnet = session();
  carnet.sessions.attach(
    ID,
    holder,
    probe(() => '100'),
  );
  let wrapper: string | null = '100';
  const running: ProcessProbe = {
    alive: (pid) => (pid === holder.pid ? wrapper !== null : true),
    start: () => wrapper,
    serverAlive: () => false,
  };
  const current = { ...carnet.sessions.require(ID), harnessPid: 7777 };
  const kill = vi.fn(() => {
    wrapper = null;
  });
  await expect(
    detachTerminal(carnet, current, holder, { probe: running, kill, waitMs: 50 }),
  ).rejects.toThrow('stays attached: process 7777 did not end');
  expect(kill.mock.calls).toEqual([[holder.pid]]);
  expect(carnet.sessions.require(ID).attachedTo).toMatchObject({ pid: holder.pid });
  expect(() => detachHolder(current, running)).toThrow('process 7777 still runs');
});

test('a detach no terminal can finish leaves a server session, and the server starts', () => {
  const env = testHome();
  createWorkspace('shop', { env, repos: [tempDirectory('repo-')] });
  const store = openCarnetStore({ env });
  const carnet = store.workspace('shop');
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  carnet.sessions.attach(session.id, { kind: 'server' });
  carnet.sessions.askDetach(session.id);
  // Another conversation than its own cannot be resumed in a terminal.
  carnet.sessions.setHarnessRef(session.id, 'another');

  expect(store.releaseServerSessions()).toEqual([session.id]);

  expect(carnet.sessions.require(session.id)).toMatchObject({
    attachedTo: null,
    interface: 'rucher',
    mode: 'server',
  });
  expect(carnet.sessions.detachAsked(session.id)).toBe(false);
  store.close();
});
