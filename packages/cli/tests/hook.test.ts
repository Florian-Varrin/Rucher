import { loadKinds, requireKind } from '@rucher/config';
import { databasePath, rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AGENT_BRIEF_HINT,
  createWorkspace,
  forkStartContext,
  migrations,
  openCarnet,
  rulesVersion,
  STOP_NUDGE,
  STOPPED_NOTE,
  SUBAGENT_RULES,
} from '@rucher/core';
import { expect, test } from 'vite-plus/test';
import {
  postToolUse,
  sessionStart,
  subagentStart,
  subagentStop,
  userPromptSubmit,
} from '../src/commands/hook.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

const builtIn = (kind: string) =>
  requireKind(loadKinds(rucherPaths({ RUCHER_HOME: tempDirectory('home-') }).config, null), kind);

function workspace() {
  const api = tempDirectory('repo-api-');
  mkdirSync(join(api, 'src'), { recursive: true });
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [api] });
  const root = workspace.runDirectory;
  const env = {
    ...home,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
  };
  return { root, api, env };
}

test('records the session of the launcher workspace with pid and repo', () => {
  const { root, api, env } = workspace();
  const io = makeIo({ env: { ...env, RUCHER_WS: 'shop' } });
  const payload = JSON.stringify({
    session_id: SESSION,
    cwd: join(api, 'src'),
    source: 'startup',
  });
  expect(sessionStart(payload, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
  const carnet = openCarnet({ cwd: root, env });
  expect(carnet.sessions.get(SESSION)).toMatchObject({
    kind: 'temp',
    repo: api.split('/').at(-1),
    harnessPid: 4242,
  });
  carnet.close();
});

test('a database newer than this rucher never blocks the turn', () => {
  const { root, env } = workspace();
  mkdirSync(dirname(databasePath(env)), { recursive: true });
  const newer = new DatabaseSync(databasePath(env));
  newer.exec(`PRAGMA user_version = ${migrations.length + 1}`);
  newer.close();
  const io = makeIo({ env });
  expect(userPromptSubmit(JSON.stringify({ session_id: SESSION, cwd: root }), io)).toBe(0);
  expect(io.errors).toEqual([expect.stringContaining('newer than this rucher')]);
});

test('outside any workspace it stays silent and succeeds', () => {
  const io = makeIo({ env: { RUCHER_HOME: tempDirectory('home-') } });
  const payload = JSON.stringify({ session_id: SESSION, cwd: tempDirectory('noworkspace-') });
  expect(sessionStart(payload, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
});

test('a session outside any workspace is not recorded, even when launched by rucher', () => {
  const env = { RUCHER_HOME: tempDirectory('home-'), RUCHER_SESSION_ID: SESSION };
  const io = makeIo({ env });
  const payload = JSON.stringify({ session_id: SESSION, cwd: tempDirectory('noworkspace-') });
  expect(sessionStart(payload, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
  const carnet = openCarnet({ env, sessionId: SESSION });
  expect(carnet.sessions.get(SESSION)).toBeUndefined();
  carnet.close();
});

test('malformed input never fails the hook', () => {
  const io = makeIo();
  expect(sessionStart('not json', io)).toBe(0);
  expect(io.errors.join('')).toMatch(/^rucher hook: /);
  const io2 = makeIo();
  expect(sessionStart('{}', io2)).toBe(0);
  expect(io2.errors.join('')).toContain('session_id');
});

test('on resume it prints the session state as additional context', () => {
  const { root, env } = workspace();
  const startup = JSON.stringify({ session_id: SESSION, cwd: root, source: 'startup' });
  sessionStart(startup, makeIo({ env }));
  const io = makeIo({ env });
  expect(
    sessionStart(JSON.stringify({ session_id: SESSION, cwd: root, source: 'resume' }), io),
  ).toBe(0);
  const output = JSON.parse(io.output.join('')) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(output.hookSpecificOutput.hookEventName).toBe('SessionStart');
  expect(output.hookSpecificOutput.additionalContext).toContain('Full state: session_resume_info');
});

test('subagent hooks keep a fork that stopped without agent_done running', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'lost', task: 't', kind: 'plan' });
  carnet.close();
  const io = makeIo({ env });
  const payload = (event: string, active = false) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: 'a1',
      agent_type: 'fork',
      hook_event_name: event,
      stop_hook_active: active,
    });
  expect(subagentStart(payload('SubagentStart'), io)).toBe(0);
  expect(subagentStop(payload('SubagentStop', true), io)).toBe(0);
  expect(io.errors).toEqual([]);
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'lost')).toMatchObject({
    status: 'running',
    note: STOPPED_NOTE,
    harnessAgentId: 'a1',
  });
  after.close();
});

test('subagent hooks never fail, even without agent_id or workspace', () => {
  const io = makeIo({ env: { RUCHER_HOME: tempDirectory('home-') } });
  expect(
    subagentStop(
      JSON.stringify({ session_id: SESSION, agent_id: 'a', cwd: tempDirectory('noworkspace-') }),
      io,
    ),
  ).toBe(0);
  expect(io.errors).toEqual([]);
  const io2 = makeIo();
  expect(subagentStart(JSON.stringify({ session_id: SESSION }), io2)).toBe(0);
  expect(io2.errors.join('')).toContain('agent_id');
});

test('the prompt hook names the session after a /rename and never fails', () => {
  const { root, env } = workspace();
  const io = makeIo({ env });
  sessionStart(JSON.stringify({ session_id: SESSION, cwd: root, source: 'startup' }), io);
  const prompt = JSON.stringify({ session_id: SESSION, cwd: root, session_title: 'shop-auth' });
  expect(userPromptSubmit(prompt, io)).toBe(0);
  expect(io.output).toEqual([]);
  const carnet = openCarnet({ cwd: root, env });
  expect(carnet.sessions.get(SESSION)).toMatchObject({ name: 'shop-auth', kind: 'active' });
  carnet.close();
  const outside = makeIo({ env: { RUCHER_HOME: tempDirectory('home-') } });
  expect(
    userPromptSubmit(JSON.stringify({ session_id: SESSION, cwd: tempDirectory() }), outside),
  ).toBe(0);
  expect(outside.errors).toEqual([]);
  expect(userPromptSubmit('{}', makeIo())).toBe(0);
});

test('the prompt hook reminds the main of an open discussion, and only then', () => {
  const { root, env } = workspace();
  const io = makeIo({ env });
  sessionStart(JSON.stringify({ session_id: SESSION, cwd: root, source: 'startup' }), io);
  const prompt = JSON.stringify({ session_id: SESSION, cwd: root, prompt: 'go' });
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: report,
    questions: [{ text: 'Where?', recommendation: 'Redis' }],
  });
  userPromptSubmit(prompt, io);
  expect(io.output).toEqual([]);
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'discuss' }]);
  userPromptSubmit(prompt, io);
  expect(JSON.parse(io.output.join(''))).toEqual({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        '💬 Q 1/1 of cache under discussion: once settled, agent_answer then agent_questions to resume.',
    },
  });
  carnet.close();
});

test('a stop names its fork even when the starts arrived in the wrong order', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'memory', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'launch', task: 't', kind: 'plan' });
  carnet.close();
  const io = makeIo({ env });
  const event = (name: string, agentId: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: agentId,
      hook_event_name: name,
      ...extra,
    });
  subagentStart(event('SubagentStart', 'id-launch'), io);
  subagentStart(event('SubagentStart', 'id-memory'), io);
  const tasks = [
    { id: 'id-memory', description: 'memory' },
    { id: 'id-launch', description: 'launch' },
  ];
  expect(
    subagentStop(
      event('SubagentStop', 'id-memory', { background_tasks: tasks, stop_hook_active: true }),
      io,
    ),
  ).toBe(0);
  expect(io.errors).toEqual([]);
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'memory')).toMatchObject({
    note: STOPPED_NOTE,
    harnessAgentId: 'id-memory',
  });
  expect(after.agents.get(SESSION, 'launch')).toMatchObject({
    note: null,
    harnessAgentId: 'id-launch',
  });
  after.close();
});

test('named sub-agents get the reporting rules, forks inherit them', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.close();
  const event = (agentType: string) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: `a-${agentType}`,
      agent_type: agentType,
    });
  const explore = makeIo({ env });
  expect(subagentStart(event('Explore'), explore)).toBe(0);
  expect(JSON.parse(explore.output.join(''))).toEqual({
    hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: SUBAGENT_RULES },
  });
  const fork = makeIo({ env });
  expect(subagentStart(event('fork'), fork)).toBe(0);
  expect(fork.output).toEqual([]);
});

test('a fork paired with its agent gets its contract at start, outside the main context', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.close();
  const io = makeIo({ env });
  const event = JSON.stringify({
    session_id: SESSION,
    cwd: root,
    agent_id: 'a-fork',
    agent_type: 'fork',
    description: 'cache',
  });
  expect(subagentStart(event, io)).toBe(0);
  const context = JSON.parse(io.output.join('')).hookSpecificOutput.additionalContext as string;
  expect(context).toBe(forkStartContext({ name: 'cache', kind: 'plan', kindDef: builtIn('plan') }));
  expect(context).toContain('You are a plan agent');
});

test('a helper subagent started next to a launch leaves the agent for its fork', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.close();
  const event = (agentType: string) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: `a-${agentType}`,
      agent_type: agentType,
    });
  const io = makeIo({ env });
  expect(subagentStart(event('Explore'), io)).toBe(0);
  expect(subagentStop(event('Explore'), io)).toBe(0);
  expect(subagentStart(event('fork'), io)).toBe(0);
  expect(io.errors).toEqual([]);
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'cache')).toMatchObject({
    status: 'running',
    harnessAgentId: 'a-fork',
  });
  after.close();
});

test('post-tool-use stays silent', () => {
  const { root, api, env } = workspace();
  const io = makeIo({ env });
  const payload = { session_id: SESSION, cwd: root, tool_name: 'Read' };
  const read = { ...payload, tool_input: { file_path: join(api, 'src', 'pay.ts') } };
  expect(postToolUse(JSON.stringify(read), io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
});

function twoWorkspacesSharingApi() {
  const api = tempDirectory('repo-api-');
  const env = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const shop = createWorkspace('shop', { env, repos: [api] }).runDirectory;
  const blog = createWorkspace('blog', { env, repos: [api] }).runDirectory;
  return { api, shop, blog, env };
}

test('a repo of a workspace never picks it: the hooks record nothing and stay silent', () => {
  const { api, shop, blog, env } = twoWorkspacesSharingApi();
  const io = makeIo({ env });
  const start = JSON.stringify({ session_id: SESSION, cwd: api, source: 'startup' });
  expect(sessionStart(start, io)).toBe(0);
  const submit = JSON.stringify({ session_id: SESSION, cwd: api, prompt: 'go' });
  expect(userPromptSubmit(submit, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
  for (const root of [shop, blog]) {
    const carnet = openCarnet({ cwd: root, env });
    expect(carnet.sessions.get(SESSION)).toBeUndefined();
    carnet.close();
  }
});

test('the workspace named by the launcher records a session started in its repo', () => {
  const { api, blog, env } = twoWorkspacesSharingApi();
  const pinned = makeIo({ env: { ...env, RUCHER_WS: 'blog' } });
  const start = JSON.stringify({ session_id: SESSION, cwd: api, source: 'startup' });
  expect(sessionStart(start, pinned)).toBe(0);
  const inBlog = openCarnet({ cwd: blog, env });
  expect(inBlog.sessions.get(SESSION)).toBeDefined();
  inBlog.close();
});

test('a known session id keeps the session in its workspace', () => {
  const { api, shop, blog, env } = twoWorkspacesSharingApi();
  const pinned = makeIo({ env: { ...env, RUCHER_WS: 'blog' } });
  const start = JSON.stringify({ session_id: SESSION, cwd: api, source: 'startup' });
  expect(sessionStart(start, pinned)).toBe(0);
  const compacted = JSON.stringify({ session_id: SESSION, cwd: api, source: 'compact' });
  expect(sessionStart(compacted, makeIo({ env }))).toBe(0);
  const inBlog = openCarnet({ cwd: blog, env });
  expect(inBlog.sessions.get(SESSION)?.workspace).toBe('blog');
  inBlog.close();
  const inShop = openCarnet({ cwd: shop, env });
  expect(inShop.sessions.list({ includeTemp: true })).toEqual([]);
  inShop.close();
});

function subagentMetadata(agentId: string, description: string): string {
  const directory = tempDirectory('transcripts-');
  const subagents = join(directory, SESSION, 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, `agent-${agentId}.meta.json`), JSON.stringify({ description }));
  return join(directory, `${SESSION}.jsonl`);
}

function startContext(io: ReturnType<typeof makeIo>): string {
  return JSON.parse(io.output.join('')).hookSpecificOutput.additionalContext as string;
}

test('parallel forks pair by the metadata beside the main transcript, not by start order', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'alpha', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'bravo', task: 't', kind: 'implement' });
  carnet.close();
  const io = makeIo({ env });
  const event = JSON.stringify({
    session_id: SESSION,
    cwd: root,
    agent_id: 'id-b',
    agent_type: 'fork',
    transcript_path: subagentMetadata('id-b', 'bravo'),
  });
  expect(subagentStart(event, io)).toBe(0);
  expect(startContext(io)).toBe(
    forkStartContext({ name: 'bravo', kind: 'implement', kindDef: builtIn('implement') }),
  );
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'bravo')?.harnessAgentId).toBe('id-b');
  expect(after.agents.get(SESSION, 'alpha')?.harnessAgentId).toBeNull();
  after.close();
});

test('a fork paired by a guess between siblings gets the agent_brief hint, not a contract', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'alpha', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'bravo', task: 't', kind: 'implement' });
  carnet.close();
  const event = (agentId: string) =>
    JSON.stringify({ session_id: SESSION, cwd: root, agent_id: agentId, agent_type: 'fork' });
  const first = makeIo({ env });
  expect(subagentStart(event('id-1'), first)).toBe(0);
  expect(startContext(first)).toBe(AGENT_BRIEF_HINT);
  const last = makeIo({ env });
  expect(subagentStart(event('id-2'), last)).toBe(0);
  expect(startContext(last)).toBe(
    forkStartContext({ name: 'bravo', kind: 'implement', kindDef: builtIn('implement') }),
  );
});

test('a first stop of a running fork is blocked once, then noted waiting', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'nudged', task: 't', kind: 'plan' });
  carnet.close();
  const io = makeIo({ env });
  const event = (name: string, agentId: string, active = false) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: agentId,
      agent_type: 'fork',
      hook_event_name: name,
      stop_hook_active: active,
    });
  subagentStart(event('SubagentStart', 'a1'), io);
  expect(subagentStop(event('SubagentStop', 'a1'), io)).toBe(0);
  expect(io.output.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({ hookSpecificOutput: expect.anything() }),
    { decision: 'block', reason: STOP_NUDGE },
  ]);
  const during = openCarnet({ cwd: root, env });
  expect(during.agents.get(SESSION, 'nudged')).toMatchObject({ status: 'running', note: null });
  during.close();
  const before = io.output.length;
  subagentStop(event('SubagentStop', 'a1', true), io);
  expect(io.output).toHaveLength(before);
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'nudged')).toMatchObject({ note: STOPPED_NOTE });
  after.close();
});

test('a stop of a fork that is not running, or not a fork, is never blocked', () => {
  const { root, env } = workspace();
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.agents.start(SESSION, { name: 'pending', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'asking', task: 't', kind: 'plan' });
  carnet.close();
  const io = makeIo({ env });
  const event = (name: string, agentId: string) =>
    JSON.stringify({
      session_id: SESSION,
      cwd: root,
      agent_id: agentId,
      hook_event_name: name,
    });
  subagentStart(event('SubagentStart', 'p1'), io);
  subagentStart(event('SubagentStart', 'p2'), io);
  const setup = openCarnet({ cwd: root, env });
  setup.agents.update(SESSION, 'asking', { status: 'answer' });
  setup.agents.update(SESSION, 'pending', { status: 'review' });
  setup.close();
  const before = io.output.length;
  subagentStop(event('SubagentStop', 'p1'), io);
  subagentStop(event('SubagentStop', 'p2'), io);
  subagentStop(event('SubagentStop', 'stranger'), io);
  expect(io.output).toHaveLength(before);
});
