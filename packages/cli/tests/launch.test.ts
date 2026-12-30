import { RucherError } from '@rucher/protocol';
import { existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkspace, openCarnet } from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import { sessionEnd, sessionStart } from '../src/commands/hook.ts';
import {
  abandonLaunch,
  finishLaunch,
  liveAttach,
  planFork,
  planNew,
  planResume,
  positionals,
  runLaunch,
  splitPassthrough,
  startLaunch,
} from '../src/commands/launch.ts';
import { pickerLines, pickerSessions } from '../src/commands/picker.ts';
import { launchVersionEnv } from '../src/update-notice.ts';
import { makeIo, tempDirectory, withoutInjection, writeConversation } from './helpers.ts';

function shopWorkspace() {
  const api = join(tempDirectory('repos-'), 'shop-api');
  mkdirSync(join(api, 'src'), { recursive: true });
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_CONFIG_DIR: tempDirectory('claude-') };
  const root = createWorkspace('shop', { env, repos: [api] }).runDirectory;
  const carnet = openCarnet({ workspace: 'shop', env });
  return { root, api, env, carnet };
}

test('arguments after -- are passed through, positionals are read before them', () => {
  const { own, passthrough } = splitPassthrough(['shop-auth', '--', '--model', 'opus']);
  expect(passthrough).toEqual(['--model', 'opus']);
  expect(positionals(own)).toEqual(['shop-auth']);
  expect(splitPassthrough(['--', '-p', 'hi'])).toEqual({ own: [], passthrough: ['-p', 'hi'] });
  expect(positionals(['main', 'alt', '--active'])).toEqual(['main', 'alt']);
});

test("rucher new starts a named active session from the workspace's run directory", () => {
  const { root, api, carnet } = shopWorkspace();
  const plan = planNew(carnet, makeIo({ cwd: join(api, 'src') }), {
    kind: 'active',
    name: 'shop-auth',
    passthrough: ['--model', 'opus'],
  });
  expect(plan.command).toBe('claude');
  expect(withoutInjection(plan.args)).toEqual([
    '--session-id',
    plan.plan.sessionId,
    '--name',
    'shop-auth',
    '--append-system-prompt-file',
    expect.stringMatching(/state\/prompts\/.+\.md$/),
    '--add-dir',
    api,
    '--model',
    'opus',
  ]);
  const injected = plan.args.slice(plan.args.indexOf('--plugin-dir'));
  expect(injected.slice(0, 3)).toEqual([
    '--plugin-dir',
    expect.stringMatching(/plugins\/claude-code$/),
    '--mcp-config',
  ]);
  expect(JSON.parse(injected[3]!)).toEqual({
    mcpServers: {
      rucher: {
        command: process.execPath,
        args: [expect.stringMatching(/cli\.mjs$/), 'mcp'],
        env: {},
      },
    },
  });
  expect(plan.cwd).toBe(root);
  expect(plan.env).toEqual({
    RUCHER_SESSION_ID: plan.plan.sessionId,
    CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
    RUCHER_PROMPT_VERSION: expect.stringMatching(/^[0-9a-f]{12}$/),
    RUCHER_SESSION_NAME: 'shop-auth',
    RUCHER_WS: 'shop',
    ...launchVersionEnv,
  });
  expect(carnet.sessions.require(plan.plan.sessionId)).toMatchObject({
    name: 'shop-auth',
    kind: 'active',
    status: 'running',
    cwd: root,
    repo: 'shop-api',
    lastTitle: 'shop-auth',
  });
  expect(() => planNew(carnet, makeIo(), { kind: 'active' })).toThrowError(/needs a name/);
  expect(() => planNew(carnet, makeIo(), { kind: 'active', name: 'shop-auth' })).toThrowError(
    /already exists/,
  );
});

test('rucher tmp starts a temp session, named or not', () => {
  const { api, carnet } = shopWorkspace();
  const unnamed = planNew(carnet, makeIo(), { kind: 'temp' });
  expect(withoutInjection(unnamed.args)).toEqual([
    '--session-id',
    unnamed.plan.sessionId,
    '--append-system-prompt-file',
    expect.stringMatching(/state\/prompts\/.+\.md$/),
    '--add-dir',
    api,
  ]);
  expect(carnet.sessions.require(unnamed.plan.sessionId)).toMatchObject({
    kind: 'temp',
    name: null,
  });
  const named = planNew(carnet, makeIo(), { kind: 'temp', name: 'shop-try' });
  expect(carnet.sessions.require(named.plan.sessionId).kind).toBe('temp');
});

test('a launch runs the session, and its exit ends it once', () => {
  const { root, api, env, carnet } = shopWorkspace();
  const plan = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  finishLaunch(carnet, plan);
  const id = plan.plan.sessionId;
  writeConversation(env, root, id);
  expect(carnet.sessions.require(id).status).toBe('idle');
  expect(carnet.sessions.require(id).endedAt).not.toBeNull();
  finishLaunch(carnet, plan);
  expect(carnet.events.read(id).filter((event) => event.type === 'session.ended')).toHaveLength(1);
  const resume = planResume(carnet, makeIo({ env }), 'shop-auth', ['-p', 'hi']);
  expect(withoutInjection(resume.args)).toEqual([
    '--resume',
    id,
    '--name',
    'shop-auth',
    '--append-system-prompt-file',
    expect.stringMatching(/state\/prompts\/.+\.md$/),
    '--add-dir',
    api,
    '-p',
    'hi',
  ]);
  startLaunch(carnet, resume);
  expect(carnet.sessions.require(id).status).toBe('running');
});

test('rucher fork creates the branch under its own id; the hook keeps the row as it is', () => {
  const { root, api, env, carnet } = shopWorkspace();
  const parent = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  carnet.sessions.recordPromptVersion(parent.plan.sessionId, 'abcdef012345');
  writeConversation(env, root, parent.plan.sessionId);
  const fork = planFork(carnet, makeIo({ env }), 'shop-auth', { name: 'shop-auth-alt' });
  const id = fork.plan.sessionId;
  expect(id).not.toBe(parent.plan.sessionId);
  expect(withoutInjection(fork.args)).toEqual([
    '--resume',
    parent.plan.sessionId,
    '--fork-session',
    '--session-id',
    id,
    '--name',
    'shop-auth-alt',
    '--append-system-prompt-file',
    expect.stringMatching(/state\/prompts\/.+\.md$/),
    '--add-dir',
    api,
  ]);
  expect(fork.env).toMatchObject({
    RUCHER_SESSION_ID: id,
    RUCHER_SESSION_NAME: 'shop-auth-alt',
    RUCHER_PROMPT_VERSION: 'abcdef012345',
  });
  expect(carnet.sessions.require(id)).toMatchObject({
    parentId: parent.plan.sessionId,
    kind: 'temp',
    name: 'shop-auth-alt',
    interface: 'claude-code',
    promptVersion: 'abcdef012345',
  });
  startLaunch(carnet, fork, process.pid);
  expect(carnet.sessions.require(id).attachedTo).toMatchObject({
    kind: 'interactive',
    pid: process.pid,
  });
  expect(() => liveAttach(carnet, makeIo({ env }), id, () => undefined)).toThrowError(
    /attached to process/,
  );
  carnet.close();
  const payload = JSON.stringify({
    session_id: id,
    cwd: root,
    source: 'fork',
    session_title: 'shop-auth-alt',
  });
  expect(sessionStart(payload, makeIo({ env: { ...env, ...fork.env } }))).toBe(0);
  const after = openCarnet({ cwd: root, env });
  expect(after.sessions.require(id)).toMatchObject({
    parentId: parent.plan.sessionId,
    kind: 'temp',
    name: 'shop-auth-alt',
    status: 'running',
  });
  finishLaunch(after, fork, process.pid);
  expect(after.sessions.require(id)).toMatchObject({ status: 'idle', attachedTo: null });
  expect(() => planFork(after, makeIo({ env }), 'shop-auth', { active: true })).toThrowError(
    /needs a name/,
  );
  after.close();
});

test('a fork made inside the harness is recorded under the parent from the launch env', () => {
  const { root, env, carnet } = shopWorkspace();
  const parent = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  carnet.close();
  const payload = JSON.stringify({ session_id: 'branch', cwd: root, source: 'fork' });
  expect(sessionStart(payload, makeIo({ env: { ...env, ...parent.env } }))).toBe(0);
  const after = openCarnet({ cwd: root, env });
  expect(after.sessions.require('branch').parentId).toBe(parent.plan.sessionId);
  after.close();
});

test('the session-end hook ends a session launched outside rucher, and never fails', () => {
  const { root, env, carnet } = shopWorkspace();
  carnet.close();
  const start = JSON.stringify({ session_id: 'outside', cwd: root, source: 'startup' });
  sessionStart(start, makeIo({ env }));
  const io = makeIo({ env });
  const end = JSON.stringify({ session_id: 'outside', cwd: root, reason: 'prompt_input_exit' });
  expect(sessionEnd(end, io)).toBe(0);
  expect(io.output).toEqual([]);
  const after = openCarnet({ cwd: root, env });
  expect(after.sessions.require('outside').status).toBe('idle');
  after.close();
  expect(sessionEnd(JSON.stringify({ session_id: 'unknown', cwd: root }), makeIo({ env }))).toBe(0);
  expect(sessionEnd('{}', makeIo({ env }))).toBe(0);
});

test('the picker lists named sessions first, then temp ones by short id', () => {
  const { carnet } = shopWorkspace();
  planNew(carnet, makeIo(), { kind: 'temp' });
  planNew(carnet, makeIo(), { kind: 'active', name: 'shop-auth' });
  const sessions = pickerSessions(carnet);
  expect(sessions.map((session) => session.name)).toEqual(['shop-auth', null]);
  const lines = pickerLines(sessions, new Date());
  expect(lines[0]).toMatch(/^1 {2}shop-auth {2}active {2}running {2}\d{2}:\d{2} {2}[0-9a-f]{8}$/);
  expect(lines[1]).toMatch(/^2 {2}[0-9a-f]{8} +temp +running/);
});

test('rucher new renders the run directory before launching, and needs a workspace', () => {
  const { root, carnet } = shopWorkspace();
  rmSync(root, { recursive: true });
  const plan = planNew(carnet, makeIo(), { kind: 'temp' });
  expect(plan.cwd).toBe(root);
  expect(lstatSync(join(root, 'CLAUDE.md')).isFile()).toBe(true);
  expect(existsSync(join(root, '.claude', 'settings.json'))).toBe(true);

  const env = { RUCHER_HOME: tempDirectory('home-') };
  const free = openCarnet({ env, cwd: tempDirectory('free-') });
  expect(() =>
    planNew(free, makeIo({ cwd: tempDirectory('here-'), env }), { kind: 'temp' }),
  ).toThrow(/pass --ws/);
  expect(free.sessions.list({ includeTemp: true })).toEqual([]);
});

test('resume and fork re-render the workspace of the session and keep its directory', () => {
  const { root, carnet, env } = shopWorkspace();
  const plan = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  writeConversation(env, root, plan.plan.sessionId);
  rmSync(join(root, '.claude'), { recursive: true });
  const resumed = planResume(carnet, makeIo({ env }), 'shop-auth');
  expect(resumed.cwd).toBe(root);
  expect(resumed.env.RUCHER_WS).toBe('shop');
  expect(existsSync(join(root, '.claude', 'settings.json'))).toBe(true);
  expect(planFork(carnet, makeIo({ env }), 'shop-auth').cwd).toBe(root);
  expect(plan.plan.sessionId).toBeDefined();
});

test('resume fails clearly when the recorded directory is gone', () => {
  const { carnet, env } = shopWorkspace();
  const gone = join(tempDirectory('gone-'), 'repo');
  mkdirSync(gone);
  carnet.sessions.create({ id: 'shop-gone-id', kind: 'active', name: 'shop-gone', cwd: gone });
  rmSync(gone, { recursive: true });
  expect(() => planResume(carnet, makeIo({ env }), 'shop-gone')).toThrowError(/no longer exists/);
});

test('resume starts a session closed before its first message under the same id and name', () => {
  const { root, api, env, carnet } = shopWorkspace();
  const plan = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  finishLaunch(carnet, plan);
  const id = plan.plan.sessionId;
  const io = makeIo({ env });
  const fresh = planResume(carnet, io, 'shop-auth');
  expect(withoutInjection(fresh.args)).toEqual([
    '--session-id',
    id,
    '--name',
    'shop-auth',
    '--append-system-prompt-file',
    expect.stringMatching(/state\/prompts\/.+\.md$/),
    '--add-dir',
    api,
  ]);
  expect(fresh).toMatchObject({ cwd: root, plan: { sessionId: id } });
  expect(io.errors).toEqual(['no conversation yet for shop-auth: starting it\n']);
  expect(carnet.sessions.require(id).name).toBe('shop-auth');
});

test('resume keeps --resume when the conversation is filed under another directory', () => {
  const { env, carnet } = shopWorkspace();
  const plan = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  writeConversation(env, tempDirectory('elsewhere-'), plan.plan.sessionId);
  const io = makeIo({ env });
  expect(planResume(carnet, io, 'shop-auth').args.slice(0, 2)).toEqual([
    '--resume',
    plan.plan.sessionId,
  ]);
  expect(io.errors).toEqual([]);
});

test('fork refuses a session with no conversation yet and points to resume', () => {
  const { env, carnet } = shopWorkspace();
  planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  let error: unknown;
  try {
    planFork(carnet, makeIo({ env }), 'shop-auth');
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(RucherError);
  expect(error).toMatchObject({
    message: 'Session shop-auth has no conversation yet, nothing to fork',
    hint: 'rucher resume shop-auth --ws shop',
  });
});

test('resume attaches to a session the harness runs in the background, without marking a launch', () => {
  const { carnet, env } = shopWorkspace();
  const created = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  const id = created.plan.sessionId;
  startLaunch(carnet, created);
  const io = makeIo({ env });
  const attach = liveAttach(carnet, io, 'shop-auth', (sessionId) =>
    sessionId === id ? { kind: 'background', id: 'abc123' } : undefined,
  );
  expect(attach).toMatchObject({ attach: true, command: 'claude', args: ['attach', 'abc123'] });
  expect(io.errors.join('')).toContain('shop-auth is running in the background: attaching');
  expect(carnet.sessions.require(id).status).toBe('running');
});

test('resume refuses a session open in another terminal, and resumes one not live', () => {
  const { carnet, env } = shopWorkspace();
  planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  expect(() =>
    liveAttach(carnet, makeIo({ env }), 'shop-auth', () => ({ kind: 'interactive' })),
  ).toThrowError(/already open in another terminal/);
  expect(liveAttach(carnet, makeIo({ env }), 'shop-auth', () => undefined)).toBeUndefined();
});

test('resume refuses a session a live launcher child holds, and takes it once the child is gone', () => {
  const { carnet, env } = shopWorkspace();
  const created = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  startLaunch(carnet, created, process.pid);
  let error: RucherError | undefined;
  try {
    liveAttach(carnet, makeIo({ env }), 'shop-auth', () => undefined);
  } catch (caught) {
    error = caught as RucherError;
  }
  expect(error?.code).toBe('ATTACHED');
  finishLaunch(carnet, created, process.pid);
  expect(carnet.sessions.require(created.plan.sessionId).attachedTo).toBeNull();
  expect(liveAttach(carnet, makeIo({ env }), 'shop-auth', () => undefined)).toBeUndefined();
});

test('a launch whose attach fails stops the child and fails once it is gone', async () => {
  const { carnet, env } = shopWorkspace();
  const created = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  let child: number | undefined;
  const launch = {
    ...created,
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 60000)'],
  };
  await expect(
    runLaunch(launch, env, (pid) => {
      child = pid;
      throw new RucherError('ATTACHED', 'held');
    }),
  ).rejects.toThrow('held');
  expect(() => process.kill(child!, 0)).toThrow();
});

test('an abandoned launch removes a new or forked row, and keeps a resumed one', () => {
  const { carnet, env, root } = shopWorkspace();
  const parent = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-auth' });
  writeConversation(env, root, parent.plan.sessionId);
  const fork = planFork(carnet, makeIo({ env }), 'shop-auth', { name: 'shop-auth-alt' });
  const created = planNew(carnet, makeIo({ env }), { kind: 'active', name: 'shop-cache' });
  const resumed = planResume(carnet, makeIo({ env }), 'shop-auth');
  for (const launch of [fork, created, resumed]) abandonLaunch(carnet, launch);
  expect(carnet.sessions.get(fork.plan.sessionId)).toBeUndefined();
  expect(carnet.sessions.get(created.plan.sessionId)).toBeUndefined();
  expect(carnet.sessions.require(parent.plan.sessionId).name).toBe('shop-auth');
  carnet.close();
});
