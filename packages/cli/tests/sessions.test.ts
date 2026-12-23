import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { planResume } from '../src/commands/launch.ts';
import { sessionsMerge, sessionsOnce } from '../src/commands/sessions.ts';
import { CliError } from '../src/session.ts';
import { makeCarnet, makeIo, SESSION, withoutInjection, writeConversation } from './helpers.ts';

test('sessions lists recent and past sessions, --all adds dormant and archived ones', () => {
  const { carnet } = makeCarnet();
  const io = makeIo();
  sessionsOnce(carnet, io);
  expect(io.output.join('')).toMatch(/^0360889d {2}temp {2}idle {2}recent /);

  carnet.sessions.name(SESSION, 'shop-auth', 'Login flow');
  carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'plan' });
  carnet.sessions.ensure('other');
  carnet.sessions.name('other', 'shop-cart');
  carnet.sessions.drop('other');
  carnet.sessions.ensure('temp-session');
  const now = new Date();
  const named = makeIo();
  sessionsOnce(carnet, named, { now });
  expect(named.output.join('')).toMatch(
    /shop-auth {2}active {2}idle {2}recent {2}api {2}\S+ {2}1 agent {2}Login flow\n/,
  );
  expect(named.output.join('')).toContain('temp-ses');
  expect(named.output.join('')).not.toContain('shop-cart');

  const all = makeIo();
  sessionsOnce(carnet, all, { all: true, now });
  const names = all.output
    .join('')
    .trimEnd()
    .split('\n')
    .map((line) => line.split(' ')[0] ?? '');
  expect(names.sort()).toEqual(['shop-auth', 'shop-cart', 'temp-ses']);
});

test('resume targets claude --resume with the session id from its original cwd', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.name(SESSION, 'shop-auth');
  const io = makeIo();
  writeConversation(io.env, join(root, 'api'), SESSION);
  const resumed = planResume(carnet, io, 'shop-auth');
  expect({ ...resumed, args: withoutInjection(resumed.args) }).toMatchObject({
    command: 'claude',
    args: [
      '--resume',
      SESSION,
      '--name',
      'shop-auth',
      '--append-system-prompt-file',
      expect.any(String),
      '--add-dir',
      join(root, 'api'),
    ],
    cwd: join(root, 'api'),
  });
  expect(withoutInjection(planResume(carnet, io, SESSION).args)).toEqual([
    '--resume',
    SESSION,
    '--name',
    'shop-auth',
    '--append-system-prompt-file',
    expect.any(String),
    '--add-dir',
    join(root, 'api'),
  ]);
  expect(io.errors).toEqual([]);
});

test('resume refuses a session whose directory is gone, an archived one, and an unknown one', () => {
  const { carnet, root } = makeCarnet();
  const gone = join(root, 'gone');
  mkdirSync(gone);
  carnet.sessions.upsertFromHook({ session_id: 's2', cwd: join(gone, 'missing') });
  carnet.sessions.name('s2', 'shop-old');
  const io = makeIo();
  expect(() => planResume(carnet, io, 'shop-old')).toThrowError(/no longer exists/);
  carnet.sessions.drop('s2');
  expect(() => planResume(carnet, io, 'shop-old')).toThrowError(/archived/);
  expect(() => planResume(carnet, io, 'nope')).toThrowError(CliError);
});

test('sessions merge moves everything into the target and reports it', () => {
  const { carnet } = makeCarnet();
  carnet.sessions.ensure('provisional');
  carnet.agents.start('provisional', { name: 'lost', task: 'task', kind: 'plan' });
  carnet.sessions.name(SESSION, 'shop-auth');
  const io = makeIo();
  sessionsMerge(carnet, 'provisional', 'shop-auth', io);
  expect(io.output.join('')).toContain('merged provisio into shop-auth');
  expect(io.output.join('')).toContain('agents moved: lost');
  expect(carnet.agents.get(SESSION, 'lost')?.status).toBe('running');
  expect(() => sessionsMerge(carnet, 'missing', 'shop-auth', makeIo())).toThrowError(CliError);
});

test('sessions merge and resume accept the short ids shown by rucher sessions', () => {
  const { carnet, root } = makeCarnet();
  const split = '8c2fce7d-d378-4abf-a791-cbe8a499d65c';
  carnet.sessions.ensure(split);
  carnet.agents.start(split, { name: 'lost', task: 'task', kind: 'plan' });
  sessionsMerge(carnet, '8c2fce7d', SESSION.slice(0, 8), makeIo());
  expect(carnet.agents.get(SESSION, 'lost')?.status).toBe('running');
  const io = makeIo();
  writeConversation(io.env, join(root, 'api'), SESSION);
  expect(withoutInjection(planResume(carnet, io, SESSION.slice(0, 8)).args)).toEqual([
    '--resume',
    SESSION,
    '--append-system-prompt-file',
    expect.any(String),
    '--add-dir',
    join(root, 'api'),
  ]);
  expect(() => planResume(carnet, makeIo(), '036')).toThrowError(/at least 4 characters/);
});
