import { loadKinds, requireKind } from '@rucher/config';
import {
  backupsDirectory,
  databasePath,
  processStart,
  rucherPaths,
  serverLockPath,
} from '@rucher/system';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  preToolUse,
  sessionStart,
  subagentStart,
  subagentStop,
  userPromptSubmit,
} from '../src/commands/hook.ts';
import { launchVersionEnv, UPDATED_NOTICE } from '../src/update-notice.ts';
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
    ...launchVersionEnv,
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

test('a session another version started is told once to restart, the human and the main', () => {
  const { root, env } = workspace();
  const { RUCHER_VERSION: _, ...older } = env;
  const says = (hook: typeof postToolUse, extra = {}) => {
    const io = makeIo({ env: older });
    hook(JSON.stringify({ session_id: SESSION, cwd: root, ...extra }), io);
    expect(io.errors).toEqual([]);
    return io.output.join('');
  };
  says(sessionStart, { source: 'startup' });
  expect(says(postToolUse, { tool_name: 'Read', agent_id: 'helper' })).toBe('');
  expect(JSON.parse(says(postToolUse, { tool_name: 'Read' }))).toEqual({
    systemMessage: UPDATED_NOTICE,
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: UPDATED_NOTICE },
  });
  expect(says(postToolUse, { tool_name: 'Read' })).toBe('');
  expect(says(userPromptSubmit, { prompt: 'go' })).toBe('');
});

test('the prompt hook tells the update beside its reminder, a session of this version nothing', () => {
  const { root, env } = workspace();
  const prompt = JSON.stringify({ session_id: SESSION, cwd: root, prompt: 'go' });
  const current = makeIo({ env });
  userPromptSubmit(prompt, current);
  expect(current.output).toEqual([]);
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const reportPath = join(root, 'cache.md');
  writeFileSync(reportPath, '# c\n');
  const questions = [{ text: 'Where?', recommendation: 'Redis' }];
  carnet.agents.finishWith(SESSION, 'cache', { reportPath, questions });
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'discuss' }]);
  carnet.close();
  const io = makeIo({ env: { ...env, RUCHER_VERSION: '0.0.1' } });
  userPromptSubmit(prompt, io);
  const told = JSON.parse(io.output.join('')) as {
    systemMessage: string;
    hookSpecificOutput: { additionalContext: string };
  };
  expect(told.systemMessage).toBe(UPDATED_NOTICE);
  expect(told.hookSpecificOutput.additionalContext).toContain(UPDATED_NOTICE);
  expect(told.hookSpecificOutput.additionalContext).toContain('Q 1/1 of cache under discussion');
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

function subagentsAtWork() {
  const { root, env: base } = workspace();
  const env: NodeJS.ProcessEnv = { ...base };
  const carnet = openCarnet({ cwd: root, env });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  const ids = Object.fromEntries(
    (
      [
        ['map', 'plan'],
        ['fix', 'implement'],
      ] as const
    ).map(([name, kind]) => {
      const { id } = carnet.agents.start(SESSION, { name, task: 't', kind });
      carnet.agents.pairSubagent(SESSION, `a-${kind}`, [name], 'fork');
      return [kind, id];
    }),
  );
  carnet.close();
  const notes = join(root, 'notes', `map-${ids.plan}.md`);
  const start = (
    agentId: string | undefined,
    source = 'compact',
    extra: Record<string, unknown> = {},
  ) => {
    const io = makeIo({ env });
    const payload = {
      session_id: SESSION,
      cwd: root,
      source,
      ...(agentId ? { agent_id: agentId, agent_type: 'fork' } : {}),
      ...extra,
    };
    expect(sessionStart(JSON.stringify(payload), io)).toBe(0);
    expect(io.errors).toEqual([]);
    return io.output.length
      ? (JSON.parse(io.output.join('')).hookSpecificOutput.additionalContext as string)
      : undefined;
  };
  return { root, env, ids, notes, start };
}

test('a compacted subagent is told what to reread, never the main digest', () => {
  const { notes, ids, root, start } = subagentsAtWork();
  expect(start('a-plan')).toBe(
    `Your context was just compacted, so details may be missing. You have no notes: start \`${notes}\` now with what you still know, and recheck in the code any reference you can no longer vouch for.`,
  );
  mkdirSync(dirname(notes), { recursive: true });
  writeFileSync(notes, 'finding\n');
  expect(start('a-plan')).toBe(
    `Your context was just compacted, so details may be missing. Before going on, reread your notes in \`${notes}\`, then recheck in the code any reference you can no longer vouch for.`,
  );
  expect(start('a-implement')).toBe(
    'Your context was just compacted, so details may be missing. Before going on, reread your brief with `agent_brief` (name `fix`) and your diff, then recheck in the code any reference you can no longer vouch for.',
  );
  const kept = join(root, 'notes', `fix-${ids.implement}.md`);
  writeFileSync(kept, 'from the plan\n');
  expect(start('a-implement')).toContain(
    `with \`agent_brief\` (name \`fix\`), your notes in \`${kept}\` and your diff`,
  );
  const main = start(undefined);
  expect(main).toContain('Agents: 2 running');
  expect(main).not.toContain('just compacted');
});

test('a subagent session start never runs the main one', () => {
  const { root, env, start } = subagentsAtWork();
  const state = () => {
    const carnet = openCarnet({ cwd: root, env });
    const read = {
      session: carnet.sessions.get(SESSION),
      events: carnet.events.read(SESSION, 50),
    };
    carnet.close();
    return read;
  };
  const before = state();
  expect(start('a-helper')).toBeUndefined();
  expect(start('a-plan', 'startup')).toBeUndefined();
  expect(start('a-plan', 'resume')).toBeUndefined();
  expect(state()).toEqual(before);
});

test('the stop of the compaction summarizer is ignored', () => {
  const { root, env } = subagentsAtWork();
  const agents = () => {
    const carnet = openCarnet({ cwd: root, env });
    const listed = carnet.agents.list(SESSION);
    carnet.close();
    return listed;
  };
  const before = agents();
  const io = makeIo({ env });
  const payload = JSON.stringify({
    session_id: SESSION,
    cwd: root,
    agent_id: 'a-summarizer',
    agent_type: '',
    agent_transcript_path: join(root, 'missing', 'agent-a-summarizer.jsonl'),
    last_assistant_message: 'Summary of the conversation',
    stop_hook_active: false,
  });
  expect(subagentStop(payload, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors).toEqual([]);
  expect(agents()).toEqual(before);
});

test('a helper named like an agent gets nothing and leaves its pairing', () => {
  const { root, env, start } = subagentsAtWork();
  const transcript = subagentMetadata('a-helper', 'map');
  const helper = { agent_type: 'general-purpose', transcript_path: transcript };
  expect(start('a-helper', 'compact', helper)).toBeUndefined();
  const carnet = openCarnet({ cwd: root, env });
  expect(carnet.agents.get(SESSION, 'map')?.harnessAgentId).toBe('a-plan');
  carnet.close();
});

test('a closed agent gets no reread line', () => {
  const { root, env, start } = subagentsAtWork();
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.drop(SESSION, 'map');
  carnet.close();
  expect(start('a-plan')).toBeUndefined();
});

function boundary(uuid: string, agentId: string): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid,
    agentId,
    isSidechain: true,
    compactMetadata: { trigger: 'auto', preTokens: 70_000, postTokens: 20_000 },
  });
}

// The transcript Claude Code keeps for a subagent, beside the main's.
function compactingAgent() {
  const { root, env, ids } = subagentsAtWork();
  const carnet = openCarnet({ cwd: root, env });
  ids.research = carnet.agents.start(SESSION, { name: 'dig', task: 't', kind: 'research' }).id;
  carnet.agents.pairSubagent(SESSION, 'a-research', ['dig'], 'fork');
  carnet.close();
  const main = join(tempDirectory('transcripts-'), `${SESSION}.jsonl`);
  const directory = join(dirname(main), SESSION, 'subagents');
  mkdirSync(directory, { recursive: true });
  const write = (agentId: string, lines: string[]) =>
    writeFileSync(join(directory, `agent-${agentId}.jsonl`), `${lines.join('\n')}\n`);
  const run = (
    hook: typeof postToolUse,
    agentId: string,
    extra: object = {},
    io = makeIo({ env }),
  ) => {
    const payload = {
      session_id: SESSION,
      cwd: root,
      transcript_path: main,
      agent_id: agentId,
      agent_type: 'fork',
      tool_name: 'Read',
      ...extra,
    };
    expect(hook(JSON.stringify(payload), io)).toBe(0);
    return io.errors;
  };
  const counted = (id: number) => {
    const carnet = openCarnet({ cwd: root, env });
    const count = carnet.events.compactions(id);
    carnet.close();
    return count;
  };
  return { env, ids, write, run, counted };
}

test('each compaction of a subagent counts once, however many hooks read it', () => {
  const { ids, write, run, counted } = compactingAgent();
  write('a-plan', [boundary('u1', 'a-plan')]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  expect(counted(ids.plan!)).toBe(1);
  write('a-plan', [boundary('u1', 'a-plan'), boundary('u2', 'a-plan')]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  expect(run(subagentStop, 'a-plan', { stop_hook_active: true })).toEqual([]);
  expect(counted(ids.plan!)).toBe(2);
  // A copied transcript shares uuids with its source.
  write('a-research', [boundary('u1', 'a-research'), boundary('u2', 'a-plan')]);
  expect(run(postToolUse, 'a-research')).toEqual([]);
  expect(counted(ids.research!)).toBe(1);
});

test('the stop counts the compactions the tail no longer holds', () => {
  const { ids, write, run, counted } = compactingAgent();
  const later = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(600_000) } });
  write('a-plan', [boundary('u1', 'a-plan'), later]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  expect(counted(ids.plan!)).toBe(0);
  expect(run(subagentStop, 'a-plan')).toEqual([]);
  expect(run(subagentStop, 'a-plan', { stop_hook_active: true })).toEqual([]);
  expect(counted(ids.plan!)).toBe(1);
});

test('a tool call opens the database only for a boundary of its own', () => {
  const { env, write, run } = compactingAgent();
  // Not a database: opening it reports an error.
  writeFileSync(databasePath(env), 'x'.repeat(4096));
  write('a-plan', [JSON.stringify({ type: 'user', message: { content: 'compact_boundary' } })]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  write('a-plan', [boundary('u1', 'another')]);
  expect(run(postToolUse, 'a-plan')).toEqual([]);
  expect(run(postToolUse, 'a-missing')).toEqual([]);
  write('a-plan', [boundary('u1', 'a-plan')]);
  expect(run(postToolUse, 'a-plan')).toHaveLength(1);
});

const WARNING = 'Your context is close to being compacted.';

// With a 100k window the estimate is 67k, and the default share of it 53.6k.
function nearlyFull(settings: Record<string, unknown> = {}) {
  const { env, ids, write, run, counted } = compactingAgent();
  env.CLAUDE_CONFIG_DIR = tempDirectory('claude-');
  writeFileSync(
    join(env.CLAUDE_CONFIG_DIR, 'settings.json'),
    JSON.stringify({ autoCompactWindow: 100_000, ...settings }),
  );
  const used = (tokens: number) =>
    JSON.stringify({
      type: 'assistant',
      message: { id: `m${tokens}`, usage: { input_tokens: tokens } },
    });
  const context_window = { context_window_size: 1_000_000 };
  const call = (agentId: string, extra: object = {}) => {
    const io = makeIo({ env });
    const errors = run(postToolUse, agentId, { context_window, ...extra }, io);
    expect(errors).toEqual([]);
    return io.output.length
      ? (JSON.parse(io.output.join('')).hookSpecificOutput.additionalContext as string)
      : undefined;
  };
  const warnings = (id: number) => {
    const database = new DatabaseSync(databasePath(env));
    const row = database
      .prepare(`SELECT COUNT(*) AS n FROM events WHERE agent_id = ? AND type = 'context_warned'`)
      .get(id) as { n: number };
    database.close();
    return row.n;
  };
  return { env, ids, write, run, counted, used, call, warnings };
}

const compactedAt = (uuid: string, agentId: string, at: number) =>
  JSON.stringify({ ...JSON.parse(boundary(uuid, agentId)), timestamp: new Date(at).toISOString() });

test('a terminal agent past the estimate is warned once, and again after a compaction', () => {
  const { ids, write, used, call, warnings } = nearlyFull();
  write('a-plan', [used(53_000)]);
  expect(call('a-plan')).toBeUndefined();
  write('a-plan', [used(54_000)]);
  expect(call('a-plan')).toContain(`${WARNING} Bring your notes in `);
  expect(call('a-plan')).toBeUndefined();
  expect(warnings(ids.plan!)).toBe(1);
  const compaction = compactedAt('u1', 'a-plan', Date.now() + 1);
  write('a-plan', [used(60_000), compaction]);
  expect(call('a-plan')).toBeUndefined();
  write('a-plan', [used(60_000), compaction, used(55_000)]);
  expect(call('a-plan')).toContain(WARNING);
  expect(call('a-plan')).toBeUndefined();
  expect(warnings(ids.plan!)).toBe(2);
});

test('a compaction recorded late does not arm the warning again', () => {
  const { ids, write, run, counted, used, call, warnings } = nearlyFull();
  const early = compactedAt('u1', 'a-plan', Date.now() - 60_000);
  const later = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(600_000) } });
  write('a-plan', [early, later, used(54_000)]);
  expect(call('a-plan')).toContain(WARNING);
  expect(counted(ids.plan!)).toBe(0);
  expect(run(subagentStop, 'a-plan', { stop_hook_active: true })).toEqual([]);
  expect(counted(ids.plan!)).toBe(1);
  expect(call('a-plan')).toBeUndefined();
  expect(warnings(ids.plan!)).toBe(1);
});

test('a RUCHER_WS that names no workspace costs neither the count nor the warning', () => {
  const { env, ids, write, counted, used, call } = nearlyFull();
  env.RUCHER_WS = 'renamed';
  write('a-plan', [boundary('u1', 'a-plan'), used(54_000)]);
  expect(call('a-plan')).toContain(WARNING);
  delete env.RUCHER_WS;
  expect(counted(ids.plan!)).toBe(1);
});

test('a worktree agent is told nothing, but its warning is recorded', () => {
  const { ids, write, used, call, warnings } = nearlyFull();
  write('a-implement', [used(54_000)]);
  expect(call('a-implement')).toBeUndefined();
  expect(warnings(ids.implement!)).toBe(1);
});

test('no warning without a window, without auto-compaction, or for an agent that handed in', () => {
  const { env, ids, write, used, call, warnings } = nearlyFull();
  write('a-plan', [used(999_000)]);
  expect(call('a-plan', { context_window: undefined })).toBeUndefined();
  env.DISABLE_AUTO_COMPACT = '1';
  expect(call('a-plan')).toBeUndefined();
  delete env.DISABLE_AUTO_COMPACT;
  writeFileSync(join(env.CLAUDE_CONFIG_DIR!, '.claude.json'), '{"autoCompactEnabled":false}');
  expect(call('a-plan')).toBeUndefined();
  writeFileSync(join(env.CLAUDE_CONFIG_DIR!, '.claude.json'), '{}');
  const carnet = openCarnet({ env, workspace: 'shop' });
  carnet.agents.finish(SESSION, 'map', {
    reportPath: join(tempDirectory('report-'), 'map.md'),
    hasQuestions: false,
  });
  carnet.close();
  expect(call('a-plan')).toBeUndefined();
  expect(warnings(ids.plan!)).toBe(0);
});

test('a tool call below the estimate never opens the database', () => {
  const { env, write, used, call, run } = nearlyFull();
  writeFileSync(databasePath(env), 'x'.repeat(4096));
  write('a-plan', [used(53_000)]);
  expect(call('a-plan')).toBeUndefined();
  write('a-plan', [used(54_000)]);
  expect(run(postToolUse, 'a-plan', { context_window: { context_window_size: 1e6 } })).toHaveLength(
    1,
  );
});

test("the window saved for the transcript's model moves the estimate", () => {
  const { write, call } = nearlyFull({
    modelSettings: { 'claude-haiku-5-5': { autoCompactWindow: 200_000 } },
  });
  const used = (tokens: number, model: string) =>
    JSON.stringify({
      type: 'assistant',
      message: { id: `m${tokens}`, model, usage: { input_tokens: tokens } },
    });
  write('a-plan', [used(54_000, 'claude-haiku-5-5-20260101')]);
  expect(call('a-plan')).toBeUndefined();
  write('a-plan', [used(54_000, 'claude-opus-5-5')]);
  expect(call('a-plan')).toContain(WARNING);
});

test('under an older server a hook says what to run, lets the turn go on and writes nothing', () => {
  const { root, env } = workspace();
  const path = databasePath(env);
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(new URL('../../core/tests/fixtures/v19.sql', import.meta.url), 'utf8'));
  db.close();
  mkdirSync(dirname(serverLockPath(env)), { recursive: true });
  const holder = { pid: process.ppid, pidStart: processStart(process.ppid) };
  writeFileSync(serverLockPath(env), JSON.stringify(holder));
  const before = readFileSync(path);
  const io = makeIo({ env: { ...env, RUCHER_WS: 'shop' } });

  const payload = JSON.stringify({ session_id: SESSION, cwd: root, prompt: 'hello' });
  expect(userPromptSubmit(payload, io)).toBe(0);
  expect(io.output).toEqual([]);
  expect(io.errors.join('')).toContain('rucher server stop --force');
  expect(readFileSync(path).equals(before)).toBe(true);
  expect(existsSync(backupsDirectory(env))).toBe(false);
});

test('a terminal session runs what is under rucher run at once, judged by its own rules', () => {
  const { root, env } = workspace();
  const call = (command: string, tool = 'Bash') => {
    const io = makeIo({ env });
    const payload = { session_id: SESSION, cwd: root, tool_name: tool, tool_input: { command } };
    expect(preToolUse(JSON.stringify(payload), io)).toBe(0);
    expect(io.errors).toEqual([]);
    return io.output.length > 0 ? JSON.parse(io.output.join('')).hookSpecificOutput : undefined;
  };
  expect(call('pnpm test')).toBeUndefined();
  expect(call('rucher run -- pnpm test && git push')).toEqual({
    hookEventName: 'PreToolUse',
    updatedInput: { command: 'pnpm test && git push' },
    additionalContext: expect.stringContaining('without waiting'),
  });
  expect(call('rucher run -- git push', 'Monitor')).toMatchObject({ permissionDecision: 'deny' });
  expect(call('$(echo rucher) run -- pnpm test; rucher run pnpm test')).toMatchObject({
    permissionDecision: 'deny',
  });
});
