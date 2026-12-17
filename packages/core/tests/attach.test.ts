import { type RucherError } from '@rucher/protocol';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from 'vite-plus/test';
import { interactiveHolder, liveHolder, type ProcessProbe } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

const AT = '2026-12-08T10:00:00.000Z';

function probe(alive: Record<number, string>): ProcessProbe {
  return {
    alive: (pid) => pid in alive,
    start: (pid) => alive[pid] ?? null,
    serverAlive: () => false,
  };
}

test('a session held by a live process refuses another attach', () => {
  const { carnet } = withSession();
  const live = probe({ 41: 'boot+100', 42: 'boot+200' });
  carnet.sessions.attach(SESSION, interactiveHolder(41, AT, live), live);
  let error: RucherError | undefined;
  try {
    carnet.sessions.attach(SESSION, interactiveHolder(42, AT, live), live);
  } catch (caught) {
    error = caught as RucherError;
  }
  expect(error?.code).toBe('ATTACHED');
  expect(error?.message).toContain('process 41');
});

test('a recycled pid counts as dead: same pid, another start time', () => {
  const { carnet } = withSession();
  carnet.sessions.attach(SESSION, { kind: 'interactive', pid: 41, pidStart: 'boot+100', at: AT });
  const recycled = probe({ 41: 'boot+999' });
  expect(liveHolder(carnet.sessions.require(SESSION), recycled)).toBeNull();
  const holder = interactiveHolder(41, AT, recycled);
  expect(carnet.sessions.attach(SESSION, holder, recycled).attachedTo).toEqual(holder);
});

test('a read reports a dead holder as detached without writing', () => {
  const { carnet } = withSession();
  const holder = { kind: 'interactive', pid: 41, pidStart: 'boot+100', at: AT } as const;
  carnet.sessions.attach(SESSION, holder);
  expect(liveHolder(carnet.sessions.require(SESSION), probe({}))).toBeNull();
  expect(carnet.sessions.require(SESSION).attachedTo).toEqual(holder);
});

test('only the holder detaches', () => {
  const { carnet } = withSession();
  carnet.sessions.attach(SESSION, { kind: 'interactive', pid: 41, pidStart: 'boot+100', at: AT });
  expect(carnet.sessions.detach(SESSION, 42).attachedTo).not.toBeNull();
  expect(carnet.sessions.detach(SESSION, 41).attachedTo).toBeNull();
});

test('a killed child frees its session for the next attach', async () => {
  const { carnet } = withSession();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
  await once(child, 'spawn');
  carnet.sessions.attach(SESSION, interactiveHolder(child.pid!, AT));
  expect(() => carnet.sessions.attach(SESSION, interactiveHolder(process.pid, AT))).toThrow(
    /attached/,
  );
  child.kill('SIGKILL');
  await once(child, 'exit');
  const next = interactiveHolder(process.pid, AT);
  expect(carnet.sessions.attach(SESSION, next).attachedTo).toEqual(next);
});

test('a server holder lives as long as the server holding the lock', () => {
  const { carnet } = withSession();
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const session = carnet.sessions.require(SESSION);
  const running = { ...probe({}), serverAlive: () => true };
  expect(liveHolder(session, running)).toEqual({ kind: 'server' });
  expect(liveHolder(session, probe({}))).toBeNull();
  expect(() => carnet.sessions.attach(SESSION, { kind: 'server' }, running)).toThrow(
    /the Rucher server/,
  );
});
