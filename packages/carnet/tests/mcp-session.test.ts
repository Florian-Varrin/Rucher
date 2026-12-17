import { expect, test } from 'vite-plus/test';
import type { CarnetError } from '../src/index.ts';
import { createSessionResolver } from '../src/mcp/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

test('without a hook row, resolves from CLAUDE_CODE_SESSION_ID: a read creates nothing, a write creates a temporary row', () => {
  const { carnet, root } = makeCarnet();
  const resolver = createSessionResolver({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  expect(resolver.resolve()).toBe(SESSION);
  expect(carnet.sessions.get(SESSION)).toBeUndefined();
  expect(resolver.resolve(undefined, { write: true })).toBe(SESSION);
  expect(carnet.sessions.get(SESSION)).toMatchObject({ kind: 'temp', cwd: root });
  const before = carnet.sessions.require(SESSION).lastActiveAt;
  expect(resolver.resolve()).toBe(SESSION);
  expect(carnet.sessions.require(SESSION).lastActiveAt).toBe(before);
  expect(resolver.resolve(undefined, { write: true })).toBe(SESSION);
  expect(carnet.sessions.require(SESSION).lastActiveAt > before).toBe(true);
});

test('resolves from the claude pid recorded by the hook', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root }, { processId: 4242 });
  const resolver = createSessionResolver({ carnet, env: {}, ppid: 4242, cwd: root });
  expect(resolver.resolve()).toBe(SESSION);
});

test('an explicit session wins and is not cached', () => {
  const { carnet, root } = makeCarnet();
  const resolver = createSessionResolver({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const unrecorded = '7d1e0f42-5b6a-4c3d-9e8f-0a1b2c3d4e5f';
  expect(resolver.resolve(unrecorded)).toBe(unrecorded);
  expect(carnet.sessions.list({ includeTemp: true })).toHaveLength(0);
  expect(resolver.resolve(unrecorded, { write: true })).toBe(unrecorded);
  expect(resolver.resolve(undefined, { write: true })).toBe(SESSION);
  expect(carnet.sessions.list({ includeTemp: true })).toHaveLength(2);
});

test('an explicit session accepts a name or an id prefix, never creates a row for a typo', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure(SESSION, root);
  carnet.sessions.name(SESSION, 'shop-auth');
  const resolver = createSessionResolver({ carnet, env: {}, cwd: root, ppid: 1 });
  expect(resolver.resolve('shop-auth')).toBe(SESSION);
  expect(resolver.resolve(SESSION.slice(0, 8))).toBe(SESSION);
  expect(() => resolver.resolve('shop-typo')).toThrowError(/Unknown session/);
  expect(carnet.sessions.list({ includeTemp: true })).toHaveLength(1);
});

test('throws NO_SESSION when nothing identifies the session', () => {
  const { carnet, root } = makeCarnet();
  const resolver = createSessionResolver({ carnet, env: {}, ppid: 99, cwd: root });
  try {
    resolver.resolve();
    expect.unreachable();
  } catch (error) {
    expect((error as CarnetError).code).toBe('NO_SESSION');
  }
});

const PROVISIONAL = 'a634d82e-3715-494b-815e-b84d7fb2f142';

test('the hook row for the parent pid wins over a provisional env id', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook(
    { session_id: SESSION, cwd: root, source: 'resume' },
    { processId: 7 },
  );
  const resolver = createSessionResolver({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: PROVISIONAL },
    ppid: 7,
    cwd: root,
  });
  expect(resolver.resolve()).toBe(SESSION);
  expect(carnet.sessions.get(PROVISIONAL)).toBeUndefined();
});

test('a resume hook arriving after the server started takes over on the next call', () => {
  const { carnet, root } = makeCarnet();
  const resolver = createSessionResolver({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: PROVISIONAL },
    ppid: 7,
    cwd: root,
  });
  expect(resolver.resolve()).toBe(PROVISIONAL);
  carnet.sessions.upsertFromHook(
    { session_id: PROVISIONAL, cwd: root, source: 'startup' },
    { processId: 7 },
  );
  carnet.sessions.upsertFromHook(
    { session_id: SESSION, cwd: root, source: 'resume' },
    { processId: 7 },
  );
  expect(resolver.resolve()).toBe(SESSION);
  carnet.sessions.upsertFromHook(
    { session_id: 'cleared', cwd: root, source: 'clear' },
    { processId: 7 },
  );
  expect(resolver.resolve()).toBe('cleared');
});

test('after a --continue style resume, forks are paired in the real session', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook(
    { session_id: PROVISIONAL, cwd: root, source: 'startup' },
    { processId: 7 },
  );
  carnet.sessions.upsertFromHook(
    { session_id: SESSION, cwd: root, source: 'resume' },
    { processId: 7 },
  );
  const resolver = createSessionResolver({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: PROVISIONAL },
    ppid: 7,
    cwd: root,
  });
  carnet.agents.start(resolver.resolve(), { name: 'lost', task: 'task', kind: 'plan' });
  expect(carnet.agents.pairSubagent(SESSION, 'agent-1')?.name).toBe('lost');
  expect(carnet.agents.stopSubagent(SESSION, 'agent-1')?.status).toBe('review');
});
