import { toolPayload } from './guard-helpers.ts';
import { expect, test } from 'vite-plus/test';
import {
  handleSessionStart,
  handleToolUse,
  mainLaunchVerdict,
  renderSections,
  subagentVerdict,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function mainRun(carnet: ReturnType<typeof withSession>['carnet']) {
  const { harness, model, effort } = carnet.sessions.require(SESSION);
  return { harness, model, effort };
}

test('a fork takes the main harness, model and effort; a cold agent only what it is given', () => {
  const { carnet } = withSession();
  carnet.sessions.recordRun(SESSION, { model: 'opus', effort: 'high' });
  const fork = carnet.agents.create(SESSION, { name: 'cache', task: 't', kind: 'research' });
  expect(fork.agent).toMatchObject({ harness: 'claude-code', model: 'opus', effort: 'high' });
  const cold = carnet.agents.create(SESSION, {
    name: 'probe',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'look',
    effort: 'low',
  });
  expect(cold.agent.effort).toBe('low');
  const plain = carnet.agents.create(SESSION, {
    name: 'other',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'look',
  });
  expect(plain.agent.effort).toBeNull();
});

test("a fork may name only the main's model", () => {
  const { carnet } = withSession();
  const fork = (name: string, model: string) => () =>
    carnet.agents.create(SESSION, { name, task: 't', kind: 'research', model });
  expect(fork('unknown', 'opus')).toThrow(expect.objectContaining({ code: 'RUN_FIXED' }));
  carnet.sessions.recordRun(SESSION, { model: 'opus' });
  expect(fork('same', 'opus')().agent.model).toBe('opus');
  expect(fork('other', 'sonnet')).toThrow(expect.objectContaining({ code: 'RUN_FIXED' }));
});

test('a SessionStart model replaces the main model on a start or a resume only', () => {
  const { carnet } = withSession();
  const start = { session_id: SESSION, source: 'resume', model: 'claude-opus-4-5' };
  handleSessionStart(carnet, start, {});
  expect(mainRun(carnet).model).toBe('claude-opus-4-5');
  handleSessionStart(carnet, { ...start, model: 'claude-sonnet-4-6' }, {});
  expect(mainRun(carnet).model).toBe('claude-sonnet-4-6');
  handleSessionStart(carnet, { ...start, source: 'startup', model: 'claude-haiku-4-5' }, {});
  expect(mainRun(carnet).model).toBe('claude-haiku-4-5');
  handleSessionStart(carnet, { ...start, source: 'compact', model: 'claude-opus-4-5' }, {});
  expect(mainRun(carnet).model).toBe('claude-haiku-4-5');
});

test('the main tool calls record its effort', () => {
  const { carnet } = withSession();
  handleToolUse(carnet, { session_id: SESSION, tool_name: 'Read', effort: 'medium' });
  expect(mainRun(carnet).effort).toBe('medium');
  handleToolUse(carnet, { session_id: SESSION, tool_name: 'Read', agent_id: 'a1', effort: 'low' });
  expect(mainRun(carnet).effort).toBe('medium');
});

test('an Agent call records what the subagent runs: the main effort for a fork, its own for a cold one', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'fork-one', task: 't', kind: 'plan', context: 'fork' });
  carnet.agents.start(SESSION, {
    name: 'cold-one',
    task: 't',
    kind: 'research',
    context: 'cold',
    model: 'sonnet',
  });
  const call = { session_id: SESSION, tool_name: 'Agent', effort: 'high' };
  mainLaunchVerdict(
    carnet,
    toolPayload({
      ...call,
      subagent_type: 'fork',
      launched_names: ['fork-one'],
      launch_effort: 'low',
    }),
  );
  mainLaunchVerdict(
    carnet,
    toolPayload({
      ...call,
      subagent_type: 'rucher:research',
      launched_names: ['cold-one'],
      launch_model: 'haiku',
      launch_effort: 'max',
    }),
  );
  expect(carnet.agents.get(SESSION, 'fork-one')).toMatchObject({ effort: 'high' });
  expect(carnet.agents.get(SESSION, 'cold-one')).toMatchObject({ model: 'haiku', effort: 'max' });
  expect(mainRun(carnet).effort).toBe('high');
});

test('a subagent tool call records the effort it runs at', () => {
  const { carnet, root } = withSession();
  carnet.agents.start(SESSION, { name: 'why', task: 't', kind: 'research', context: 'fork' });
  carnet.agents.pairSubagent(SESSION, 'agent-1', ['why'], 'fork');
  const call = toolPayload({
    session_id: SESSION,
    agent_id: 'agent-1',
    agent_type: 'fork',
    tool_name: 'Read',
    file_path: `${root}/a.ts`,
    effort: 'medium',
  });
  expect(subagentVerdict(carnet, call, [], ['why']).allow).toBe(true);
  expect(carnet.agents.get(SESSION, 'why')?.effort).toBe('medium');
});

test('the status pane tags each agent and the main with its run, actions still aligned', () => {
  const { carnet } = withSession();
  carnet.sessions.recordRun(SESSION, { model: 'claude-opus-4-5-20251101', effort: 'high' });
  carnet.agents.start(SESSION, { name: 'a', task: 't', kind: 'research', model: 'sonnet' });
  carnet.agents.start(SESSION, { name: 'longer-name', task: 't', kind: 'research' });
  for (const name of ['a', 'longer-name']) {
    carnet.agents.finishWith(SESSION, name, { reportPath: '/r.md', hasQuestions: false });
  }
  const view = carnet.status.session(carnet.sessions.require(SESSION));
  const tagged = renderSections(view, { runTags: true }).split('\n');
  expect(tagged[0]).toBe('Main cc·opus-4-5·high');
  expect(tagged).toContain('  1. 👀 [rs] a cc·sonnet     inject');
  expect(tagged).toContain('  2. 👀 [rs] longer-name cc  inject');
  expect(renderSections(view).split('\n')[0]).toBe('Main');
});
