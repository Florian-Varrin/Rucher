import { RucherError } from '@rucher/protocol';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import {
  Carnet,
  MEMORY_DB,
  openDatabase,
  handleSessionStart,
  handleUserPromptSubmit,
} from '../src/index.ts';
import { claudeCodeHooks, transcriptTitle } from '../../harness-claude-code/src/index.ts';
import { makeCarnet, SESSION, tempDirectory, testWorkspace } from './helpers.ts';

test('hook upsert creates a temporary session and records repo and pid', () => {
  const { carnet, root } = makeCarnet();
  const session = carnet.sessions.upsertFromHook(
    { session_id: SESSION, cwd: join(root, 'api', 'src'), source: 'startup' },
    { processId: 4242 },
  );
  expect(session).toMatchObject({
    id: SESSION,
    name: null,
    kind: 'temp',
    repo: 'api',
    harnessPid: 4242,
    interface: 'claude-code',
  });
  expect(carnet.sessions.byHarnessProcess('claude-code', 4242)?.id).toBe(SESSION);
  expect(carnet.sessions.list()).toEqual([]);
  expect(carnet.sessions.list({ includeTemp: true })).toHaveLength(1);
});

test('repeat hook updates activity and follows a changed title', () => {
  const { carnet, root } = makeCarnet();
  const first = carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root });
  const second = carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: root,
    source: 'resume',
    session_title: 'banner',
  });
  expect(second.lastActiveAt > first.lastActiveAt).toBe(true);
  expect(second).toMatchObject({ name: 'banner', kind: 'active', repo: null });
  const third = carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: root,
    session_title: 'other',
  });
  expect(third.name).toBe('other');
});

test('a titled first start is active immediately', () => {
  const { carnet, root } = makeCarnet();
  const session = carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: root,
    session_title: 'dto',
  });
  expect(session).toMatchObject({ name: 'dto', kind: 'active' });
});

test('naming promotes a temporary session and rejects duplicates', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root });
  carnet.sessions.upsertFromHook({ session_id: 'other', cwd: root });
  const named = carnet.sessions.name(SESSION, 'small ui changes', 'durable thread');
  expect(named).toMatchObject({
    name: 'small ui changes',
    purpose: 'durable thread',
    kind: 'active',
  });
  expect(carnet.sessions.byName('small ui changes')?.id).toBe(SESSION);
  try {
    carnet.sessions.name('other', 'small ui changes');
    expect.unreachable();
  } catch (error) {
    expect((error as RucherError).code).toBe('SESSION_NAME_TAKEN');
  }
});

test('default session is the most recently active non-dropped one', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: 'a', cwd: root });
  carnet.sessions.upsertFromHook({ session_id: 'b', cwd: root });
  expect(carnet.sessions.default()?.id).toBe('b');
  carnet.sessions.touch('a');
  expect(carnet.sessions.default()?.id).toBe('a');
  carnet.sessions.drop('a');
  expect(carnet.sessions.default()?.id).toBe('b');
});

test('dropping a session closes its agents', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root });
  carnet.agents.start(SESSION, { name: 'banner', task: 'do it', kind: 'plan' });
  carnet.sessions.drop(SESSION);
  expect(carnet.sessions.get(SESSION)?.archivedAt).not.toBeNull();
  expect(carnet.agents.list(SESSION)).toEqual([]);
  expect(carnet.agents.list(SESSION, { includeClosed: true })[0]?.status).toBe('closed');
});

test('ensure creates a temporary row when the hook was missed', () => {
  const { carnet, root } = makeCarnet();
  const session = carnet.sessions.ensure(SESSION, join(root, 'api'));
  expect(session).toMatchObject({ kind: 'temp', repo: 'api' });
  expect(carnet.sessions.ensure(SESSION).createdAt).toBe(session.createdAt);
});

test('the Claude Code session payload is validated and handleSessionStart upserts', () => {
  const { carnet, root } = makeCarnet();
  const payload = claudeCodeHooks.parseSessionPayload(
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      source: 'startup',
      hook_event_name: 'SessionStart',
    }),
  );
  expect(payload).toEqual({
    session_id: SESSION,
    cwd: root,
    source: 'startup',
    session_title: undefined,
  });
  expect(handleSessionStart(carnet, payload, { processId: 7 }).session.harnessPid).toBe(7);
  expect(() => claudeCodeHooks.parseSessionPayload('{}')).toThrowError(TypeError);
});

test('find accepts a name, a full id or a unique id prefix, names first', () => {
  const { carnet, root } = makeCarnet();
  const first = '9cd374b8-9225-4ad8-8407-f38398966ed3';
  const second = '9cd3aaaa-1111-4222-8333-444455556666';
  carnet.sessions.ensure(first, root);
  carnet.sessions.ensure(second, root);
  carnet.sessions.name(second, 'shop-auth');
  expect(carnet.sessions.find('shop-auth').id).toBe(second);
  expect(carnet.sessions.find(first).id).toBe(first);
  expect(carnet.sessions.find('9cd374b8').id).toBe(first);
  expect(carnet.sessions.find('9CD374').id).toBe(first);
  carnet.sessions.name(first, '9cd3aaaa');
  expect(carnet.sessions.find('9cd3aaaa').id).toBe(first);
});

test('find refuses ambiguous, too short and unknown references', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.ensure('9cd374b8-9225-4ad8-8407-f38398966ed3', root);
  carnet.sessions.ensure('9cd3aaaa-1111-4222-8333-444455556666', root);
  const codeOf = (reference: string) => {
    try {
      carnet.sessions.find(reference);
      return 'found';
    } catch (error) {
      return error instanceof RucherError ? `${error.code}: ${error.message}` : 'other';
    }
  };
  expect(codeOf('9cd3')).toBe(
    'SESSION_AMBIGUOUS: Session id "9cd3" matches several sessions: 9cd3aaaa, 9cd374b8',
  );
  expect(codeOf('9cd')).toContain('SESSION_NOT_FOUND');
  expect(codeOf('9cd')).toContain('at least 4 characters');
  expect(codeOf('ffff')).toBe('SESSION_NOT_FOUND: Unknown session "ffff"');
  expect(codeOf('shop-typo')).toBe('SESSION_NOT_FOUND: Unknown session "shop-typo"');
});

test('a title taken by another session is not adopted', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: 'other', cwd: root, session_title: 'shop-auth' });
  const session = carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: root,
    session_title: 'shop-auth',
  });
  expect(session).toMatchObject({ name: null, kind: 'temp' });
  expect(carnet.sessions.byName('shop-auth')?.id).toBe('other');
});

test('the prompt hook names the session from the payload title', () => {
  const { carnet, root } = makeCarnet();
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root });
  const payload = claudeCodeHooks.parsePromptPayload(
    JSON.stringify({ session_id: SESSION, cwd: root, session_title: 'shop-auth', prompt: 'hi' }),
  );
  expect(handleUserPromptSubmit(carnet, claudeCodeHooks, payload)).toMatchObject({
    name: 'shop-auth',
    kind: 'active',
  });
  const unchanged = handleUserPromptSubmit(carnet, claudeCodeHooks, payload);
  expect(unchanged.name).toBe('shop-auth');
});

test('without a payload title the prompt hook reads the last transcript title', () => {
  const { carnet, root } = makeCarnet();
  const transcript = join(tempDirectory('transcript-'), 'session.jsonl');
  const line = (title: string) =>
    JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: SESSION });
  writeFileSync(transcript, `${line('shop-old')}\n{"type":"user"}\n${line('shop-cart')}\n`);
  expect(transcriptTitle(transcript)).toBe('shop-cart');
  expect(transcriptTitle(join(root, 'missing.jsonl'))).toBeUndefined();
  const session = handleUserPromptSubmit(carnet, claudeCodeHooks, {
    session_id: SESSION,
    cwd: root,
    transcript_path: transcript,
  });
  expect(session).toMatchObject({ name: 'shop-cart', kind: 'active' });
});

test('the prompt hook leaves a session without any title untouched', () => {
  const { carnet, root } = makeCarnet();
  const session = handleUserPromptSubmit(carnet, claudeCodeHooks, {
    session_id: SESSION,
    cwd: root,
  });
  expect(session).toMatchObject({ name: null, kind: 'temp' });
});

test('sessions active in the same millisecond come newest first', () => {
  const root = tempDirectory();
  const frozen = new Date('2026-11-30T12:00:00.000Z');
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { now: () => frozen });
  const later = 'b7d2e9c4-0000-4000-8000-000000000000';
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root });
  carnet.sessions.upsertFromHook({ session_id: later, cwd: root });
  expect(carnet.sessions.default()?.id).toBe(later);
  expect(carnet.sessions.list({ includeTemp: true }).map((session) => session.id)).toEqual([
    later,
    SESSION,
  ]);
});

test('sweepAged archives an idle session past its archive age and keeps a working one', () => {
  const clock = { time: Date.parse('2026-11-01T10:00:00.000Z') };
  const root = tempDirectory();
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), {
    now: () => new Date(clock.time),
    env: { RUCHER_HOME: tempDirectory('rucher-home-') },
  });
  carnet.sessions.create({ id: 'old', kind: 'temp', name: 'spike', cwd: root });
  carnet.sessions.end('old');
  carnet.sessions.create({ id: 'busy', kind: 'temp', name: 'busy', cwd: root });
  carnet.sessions.setStatus('busy', 'running');
  carnet.turn.start('busy');
  carnet.sessions.create({ id: 'other', kind: 'active', name: 'main', cwd: root });
  for (let day = 0; day < 10; day++) {
    clock.time += 86_400_000;
    carnet.events.log('other', { type: 'session.resumed' });
  }
  expect(carnet.sessions.sweepAged().map((session) => session.id)).toEqual(['old']);
  expect(carnet.sessions.require('old').archivedAt).not.toBeNull();
  expect(carnet.sessions.require('busy').archivedAt).toBeNull();
  expect(carnet.sessions.sweepAged()).toEqual([]);
});

test('sweepAged archives a session whose harness process died and keeps a live one', () => {
  const clock = { time: Date.parse('2026-11-01T10:00:00.000Z') };
  const root = tempDirectory();
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), {
    now: () => new Date(clock.time),
    env: { RUCHER_HOME: tempDirectory('rucher-home-') },
  });
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  for (const [id, processId] of [
    ['dead', deadPid],
    ['live', process.pid],
  ] as const) {
    carnet.sessions.upsertFromHook({ session_id: id, cwd: root, source: 'startup' }, { processId });
    carnet.sessions.setStatus(id, 'running');
  }
  carnet.sessions.create({ id: 'other', kind: 'active', name: 'main', cwd: root });
  for (let day = 0; day < 10; day++) {
    clock.time += 86_400_000;
    carnet.events.log('other', { type: 'session.resumed' });
  }
  expect(carnet.sessions.agedLive().map((session) => session.id)).toEqual(['live']);
  expect(carnet.sessions.sweepAged().map((session) => session.id)).toEqual(['dead']);
  expect(carnet.sessions.require('live').archivedAt).toBeNull();
});
