import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastValidWorkspacePath } from '@rucher/config';
import { createWorkspace, openCarnet, rulesVersion } from '@rucher/core';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import {
  postToolUse,
  preToolUse,
  sessionEnd,
  sessionStart,
  stopHook,
  userPromptSubmit,
} from '../src/commands/hook.ts';
import { launchVersionEnv } from '../src/update-notice.ts';
import { makeIo, SESSION, tempDirectory } from './helpers.ts';

function started() {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  const root = workspace.runDirectory;
  const env = {
    ...home,
    RUCHER_SESSION_ID: SESSION,
    RUCHER_PROMPT_VERSION: rulesVersion(workspace, home),
    ...launchVersionEnv,
  };
  const send = (hook: (stdin: string, io: ReturnType<typeof makeIo>) => number, extra = {}) => {
    const io = makeIo({ env });
    expect(hook(JSON.stringify({ session_id: SESSION, cwd: root, ...extra }), io)).toBe(0);
    return io;
  };
  const turn = () => {
    const carnet = openCarnet({ cwd: root, env });
    try {
      return carnet.turn.get(SESSION);
    } finally {
      carnet.close();
    }
  };
  send(sessionStart, { source: 'startup' });
  return { send, turn, env, root, workspace };
}

test('a prompt starts the main turn and Stop ends it', () => {
  const { send, turn } = started();
  expect(turn()).toBeNull();
  send(userPromptSubmit, { prompt: 'fix it' });
  expect(turn()).toBe('working');
  const stop = send(stopHook, { hook_event_name: 'Stop' });
  expect([...stop.output, ...stop.errors]).toEqual([]);
  expect(turn()).toBeNull();
});

test('StopFailure leaves a failed mark that the next prompt, tool call or Stop clears', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'work' });
  send(stopHook, { hook_event_name: 'StopFailure' });
  expect(turn()).toBe('failed');
  send(userPromptSubmit, { prompt: 'again' });
  expect(turn()).toBe('working');
  send(stopHook, { hook_event_name: 'StopFailure' });
  send(postToolUse, { tool_name: 'Bash', tool_input: { command: 'ls' } });
  expect(turn()).toBe('working');
  send(stopHook, { hook_event_name: 'StopFailure' });
  send(stopHook, { hook_event_name: 'Stop' });
  expect(turn()).toBeNull();
});

test("a main tool call starts the turn, a subagent's does not", () => {
  const { send, turn } = started();
  send(postToolUse, { tool_name: 'Bash', agent_id: 'sub-1', tool_input: { command: 'ls' } });
  expect(turn()).toBeNull();
  send(postToolUse, { tool_name: 'Bash', tool_input: { command: 'ls' } });
  expect(turn()).toBe('working');
});

test('AskUserQuestion makes the turn wait, its answer makes it work again', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'ask me' });
  send(preToolUse, { tool_name: 'AskUserQuestion', agent_id: 'sub-1' });
  expect(turn()).toBe('working');
  const asked = send(preToolUse, { tool_name: 'AskUserQuestion' });
  expect([...asked.output, ...asked.errors]).toEqual([]);
  expect(turn()).toBe('waiting');
  send(postToolUse, { tool_name: 'AskUserQuestion' });
  expect(turn()).toBe('working');
});

test('SessionEnd ends the turn, and a new start resets one left over, but not a compaction', () => {
  const { send, turn } = started();
  send(userPromptSubmit, { prompt: 'work' });
  send(sessionStart, { source: 'compact' });
  expect(turn()).toBe('working');
  send(sessionStart, { source: 'resume' });
  expect(turn()).toBeNull();
  send(userPromptSubmit, { prompt: 'work' });
  send(sessionEnd, { reason: 'exit' });
  expect(turn()).toBeNull();
});

test('a subagent call its kind forbids is denied, the main agent is never guarded', () => {
  const { send, env, root } = started();
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.start(SESSION, {
    name: 'hook',
    task: 't',
    kind: 'implement',
    isolatedSpace: '/wt/hook',
  });
  carnet.agents.pairSubagent(SESSION, 'f1');
  carnet.close();
  const decision = (io: ReturnType<typeof makeIo>) =>
    io.output.length === 0
      ? undefined
      : (JSON.parse(io.output.join('')) as { hookSpecificOutput: Record<string, string> })
          .hookSpecificOutput;
  const edit = { tool_name: 'Edit', tool_input: { file_path: '/repo/src/a.ts' } };
  expect(decision(send(preToolUse, edit))).toBeUndefined();
  expect(decision(send(preToolUse, { ...edit, agent_id: 'unknown' }))).toBeUndefined();
  const cold = decision(send(preToolUse, { ...edit, agent_id: 'c1', agent_type: 'rucher:review' }));
  expect(cold?.permissionDecision).toBe('deny');
  expect(cold?.permissionDecisionReason).toContain('the review contract is read-only');
  const coldBash = (command: string) =>
    decision(
      send(preToolUse, {
        tool_name: 'Bash',
        agent_id: 'c1',
        agent_type: 'rucher:review',
        tool_input: { command },
      }),
    );
  expect(coldBash('git diff')).toBeUndefined();
  expect(coldBash('rm -rf dist')).toBeUndefined();
  expect(coldBash('git commit -m x')?.permissionDecisionReason).toContain('forbids git commit');
  const coldWrite = (file_path: string) =>
    decision(
      send(preToolUse, {
        tool_name: 'Write',
        agent_id: 'c1',
        agent_type: 'rucher:review',
        tool_input: { file_path },
      }),
    );
  const scratchpad = join(tmpdir(), `claude-${process.getuid?.() ?? 0}`, 'p', 's', 'scratchpad');
  expect(coldWrite(join(scratchpad, 'c1.md'))).toBeUndefined();
  expect(coldWrite('/repo/report.md')?.permissionDecisionReason).toContain(
    'the review contract is read-only',
  );
  const coldPlan = decision(
    send(preToolUse, { ...edit, agent_id: 'c2', agent_type: 'rucher:plan' }),
  );
  expect(coldPlan?.permissionDecisionReason).toContain('the plan contract is read-only');
  const coldImplement = (tool_name: string, tool_input: Record<string, string>) =>
    decision(
      send(preToolUse, { tool_name, agent_id: 'c3', agent_type: 'rucher:implement', tool_input }),
    );
  expect(
    coldImplement('Edit', { file_path: '/repo/src/a.ts' })?.permissionDecisionReason,
  ).toContain('the implement contract is read-only');
  expect(coldImplement('Write', { file_path: join(scratchpad, 'c3.md') })).toBeUndefined();
  expect(coldImplement('Bash', { command: 'git push' })?.permissionDecisionReason).toContain(
    'forbids git commit',
  );
  const outside = decision(send(preToolUse, { ...edit, agent_id: 'f1', agent_type: 'fork' }));
  expect(outside?.permissionDecisionReason).toContain('its isolated space /wt/hook');
  const inside = { tool_name: 'Write', tool_input: { file_path: '/wt/hook/a.ts' } };
  expect(decision(send(preToolUse, { ...inside, agent_id: 'f1' }))).toBeUndefined();
});

test("a cold agent's report passes under /tmp and under CLAUDE_CODE_TMPDIR, the repo stays denied", () => {
  const { send, env } = started();
  const custom = tempDirectory('claude-tmp-');
  Object.assign(env, { CLAUDE_CODE_TMPDIR: custom });
  const uid = process.getuid?.() ?? 0;
  const write = (file_path: string) =>
    send(preToolUse, {
      tool_name: 'Write',
      agent_id: 'c1',
      agent_type: 'rucher:research',
      tool_input: { file_path },
    }).output.join('');
  expect(write(`/tmp/claude-${uid}/p/s/scratchpad/r.md`)).toBe('');
  expect(write(`${custom}/claude-${uid}/p/s/scratchpad/r.md`)).toBe('');
  expect(write('/repo/src/a.ts')).toContain('deny');
});

test('a bad workspace file never opens the fork guard', () => {
  const { send, env, workspace } = started();
  const file = join(workspace.definition, 'workspace.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), atonomy: 'x' }));
  const other = createWorkspace('blog', { env });
  writeFileSync(join(other.definition, 'workspace.json'), '{ not json');
  const io = send(preToolUse, {
    tool_name: 'Write',
    agent_id: 'c1',
    agent_type: 'rucher:research',
    tool_input: { file_path: '/repo/src/a.ts' },
  });
  expect(io.output.join('')).toContain('deny');
  expect(io.errors).toEqual([]);
});

test("a session's own workspace file, unreadable or of the wrong shape, never opens the fork guard", () => {
  const { send, workspace } = started();
  const file = join(workspace.definition, 'workspace.json');
  const valid = readFileSync(file, 'utf8');
  const write = () =>
    send(preToolUse, {
      tool_name: 'Write',
      agent_id: 'c1',
      agent_type: 'rucher:research',
      tool_input: { file_path: '/repo/src/a.ts' },
    });
  for (const broken of [
    valid.slice(0, 10),
    JSON.stringify({ ...JSON.parse(valid), repos: 'api' }),
    'null',
  ]) {
    writeFileSync(file, broken);
    const io = write();
    expect(io.output.join('')).toContain('deny');
    expect(io.errors).toEqual([]);
  }
  const fork = send(preToolUse, {
    tool_name: 'Write',
    agent_id: 'f1',
    agent_type: 'fork',
    tool_input: { file_path: '/repo/src/a.ts' },
  });
  expect(fork.output.join('')).toBe('');
  expect(fork.errors).toEqual([]);
});

test('an unrecorded session whose RUCHER_WS file is unreadable keeps the fork guard closed', () => {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  unlinkSync(lastValidWorkspacePath(rucherPaths(home).state, 'shop'));
  writeFileSync(join(workspace.definition, 'workspace.json'), '{ "repos": [');
  const cwd = tempDirectory('elsewhere-');
  const send = (extra: Record<string, unknown>) => {
    const io = makeIo({ env: { ...home, RUCHER_WS: 'shop' } });
    expect(preToolUse(JSON.stringify({ session_id: SESSION, cwd, ...extra }), io)).toBe(0);
    expect(io.errors).toEqual([]);
    return io.output.join('');
  };
  const scratchpad = join(tmpdir(), `claude-${process.getuid?.() ?? 0}`, 'p', 's', 'scratchpad');
  expect(
    send({
      tool_name: 'Write',
      agent_id: 'c1',
      agent_type: 'rucher:research',
      tool_input: { file_path: '/repo/src/a.ts' },
    }),
  ).toContain('deny');
  expect(
    send({
      tool_name: 'Write',
      agent_id: 'c1',
      agent_type: 'rucher:research',
      tool_input: { file_path: join(scratchpad, 'r.md') },
    }),
  ).toBe('');
  expect(
    send({
      tool_name: 'Write',
      agent_id: 'f1',
      agent_type: 'fork',
      tool_input: { file_path: '/repo/src/a.ts' },
    }),
  ).toContain('deny');
  expect(
    send({
      tool_name: 'Bash',
      agent_id: 'f1',
      agent_type: 'fork',
      tool_input: { command: 'git commit -m x' },
    }),
  ).toContain('deny');
  expect(
    send({
      tool_name: 'Bash',
      agent_id: 'g1',
      agent_type: 'general-purpose',
      tool_input: { command: 'ls' },
    }),
  ).toBe('');
  expect(send({ tool_name: 'EnterPlanMode', tool_input: {} })).toContain('deny');
  expect(
    send({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Plan', description: 'design', prompt: 'p' },
    }),
  ).toContain('plan agent is a Rucher fork');
});

test('an unrecorded session whose RUCHER_WS file is unreadable uses the last valid version', () => {
  const home = { RUCHER_HOME: tempDirectory('home-'), CLAUDE_PID: '4242' };
  const workspace = createWorkspace('shop', { env: home, repos: [tempDirectory('repo-api-')] });
  writeFileSync(join(workspace.definition, 'workspace.json'), '{ "repos": [');
  const cwd = tempDirectory('elsewhere-');
  const send = (extra: Record<string, unknown>) => {
    const io = makeIo({ env: { ...home, RUCHER_WS: 'shop' } });
    expect(preToolUse(JSON.stringify({ session_id: SESSION, cwd, ...extra }), io)).toBe(0);
    expect(io.errors).toEqual([]);
    return io.output.join('');
  };
  expect(
    send({
      tool_name: 'Write',
      agent_id: 'f1',
      agent_type: 'fork',
      tool_input: { file_path: '/repo/src/a.ts' },
    }),
  ).toBe('');
  expect(
    send({
      tool_name: 'Bash',
      agent_id: 'f1',
      agent_type: 'fork',
      tool_input: { command: 'git commit -m x' },
    }),
  ).toBe('');
  expect(send({ tool_name: 'EnterPlanMode', tool_input: {} })).toBe('');
  expect(
    send({
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Plan', description: 'design', prompt: 'p' },
    }),
  ).toBe('');
});

test("a sandboxed agent's writes pass in its sandbox and are denied elsewhere", () => {
  const { send, env, root } = started();
  const carnet = openCarnet({ cwd: root, env });
  const sandbox = carnet.agents.start(SESSION, {
    name: 'spike',
    task: 't',
    kind: 'research',
    sandbox: 'sandboxes/spike',
  }).sandbox;
  carnet.agents.pairSubagent(SESSION, 's1');
  carnet.close();
  const reason = (filePath: string) => {
    const io = send(preToolUse, {
      tool_name: 'Write',
      agent_id: 's1',
      tool_input: { file_path: filePath },
    });
    return io.output.length === 0
      ? undefined
      : (JSON.parse(io.output.join('')) as { hookSpecificOutput: Record<string, string> })
          .hookSpecificOutput.permissionDecisionReason;
  };
  expect(reason(`${sandbox}/spike.ts`)).toBeUndefined();
  expect(reason('/repo/src/a.ts')).toContain(`the sandbox ${sandbox}`);
});

test("the main agent's launches are guarded: built-in Plan, plan mode, wrong subagent type", () => {
  const { send, env, root } = started();
  const decision = (io: ReturnType<typeof makeIo>) =>
    io.output.length === 0
      ? undefined
      : (JSON.parse(io.output.join('')) as { hookSpecificOutput: Record<string, string> })
          .hookSpecificOutput;
  const plan = decision(
    send(preToolUse, {
      tool_name: 'Agent',
      tool_input: { subagent_type: 'Plan', description: 'design', prompt: 'p' },
    }),
  );
  expect(plan?.permissionDecision).toBe('deny');
  expect(plan?.permissionDecisionReason).toContain('/rucher:start plan');
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.close();
  expect(
    decision(send(preToolUse, { tool_name: 'EnterPlanMode', tool_input: {} }))
      ?.permissionDecisionReason,
  ).toContain('cache is a Rucher plan agent waiting for its fork');
  const launch = (subagent_type: string) =>
    decision(
      send(preToolUse, {
        tool_name: 'Agent',
        tool_input: { subagent_type, description: 'cache', prompt: 'You are agent `cache`.' },
      }),
    );
  expect(launch('general-purpose')?.permissionDecision).toBe('deny');
  expect(launch('fork')).toBeUndefined();
});

test('a fork paired with a sibling by start order is judged as itself from its first call', () => {
  const { send, env, root } = started();
  const carnet = openCarnet({ cwd: root, env });
  carnet.agents.start(SESSION, {
    name: 'alpha',
    task: 't',
    kind: 'implement',
    isolatedSpace: '/wt/a',
  });
  carnet.agents.start(SESSION, {
    name: 'bravo',
    task: 't',
    kind: 'implement',
    isolatedSpace: '/wt/b',
  });
  expect(carnet.agents.pairSubagent(SESSION, 'f-b')?.name).toBe('alpha');
  carnet.close();
  const transcripts = tempDirectory('transcripts-');
  const subagents = join(transcripts, SESSION, 'subagents');
  mkdirSync(subagents, { recursive: true });
  writeFileSync(join(subagents, 'agent-f-b.meta.json'), JSON.stringify({ description: 'bravo' }));
  const write = (filePath: string) => {
    const io = send(preToolUse, {
      tool_name: 'Write',
      tool_input: { file_path: filePath },
      agent_id: 'f-b',
      agent_type: 'fork',
      transcript_path: join(transcripts, `${SESSION}.jsonl`),
    });
    return io.output.join('');
  };
  expect(write('/wt/b/report.md')).toBe('');
  expect(write('/wt/a/src.ts')).toContain('its isolated space /wt/b');
  const after = openCarnet({ cwd: root, env });
  expect(after.agents.get(SESSION, 'alpha')?.harnessAgentId).toBeNull();
  after.close();
});
