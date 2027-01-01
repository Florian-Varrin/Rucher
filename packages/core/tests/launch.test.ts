import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { claudeCodeDialect } from '../../harness-claude-code/src/index.ts';
import { expect, test } from 'vite-plus/test';
import { builtInPlanDenied, Carnet, MEMORY_DB, openDatabase } from '../src/index.ts';
import { guardMainLaunch } from './guard-helpers.ts';
import { SESSION, tempDirectory, withSession, workspaceAt } from './helpers.ts';

function setup() {
  let time = Date.parse('2026-11-01T10:00:00.000Z');
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const workspace = workspaceAt(root, 'g', [join(root, 'api')]);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, {
    now: () => new Date((time += 10)),
  });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  return carnet;
}

const agentCall = (subagent_type: string, description?: string, promptName?: string) => ({
  session_id: SESSION,
  call: claudeCodeDialect.toolCall('Agent', { subagent_type }),
  launched_names: [description, promptName].filter((name): name is string => Boolean(name)),
});

test('the built-in Plan subagent is always denied in a Rucher session', () => {
  const carnet = setup();
  expect(guardMainLaunch(carnet, agentCall('Plan', 'design the cache'))).toBe(
    builtInPlanDenied(claudeCodeDialect.launcher!),
  );
  expect(guardMainLaunch(carnet, agentCall('Explore', 'find callers'))).toBeUndefined();
  expect(guardMainLaunch(carnet, { ...agentCall('Plan'), session_id: 'unknown' })).toBeUndefined();
});

test('an Agent call naming a registered agent must use its kind subagent type', () => {
  const carnet = setup();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'why', task: 't', kind: 'research' });
  carnet.agents.start(SESSION, { name: 'look', task: 't', kind: 'review', target: 'main' });
  expect(guardMainLaunch(carnet, agentCall('general-purpose', 'cache'))).toBe(
    'cache is a Rucher plan agent: launch it with subagent_type fork, or the rucher plan agent with --cold, not general-purpose.',
  );
  expect(guardMainLaunch(carnet, agentCall('fork', 'other', 'look'))).toMatch(
    /look is a Rucher review agent/,
  );
  expect(guardMainLaunch(carnet, agentCall('rucher:research', 'why'))).toBeUndefined();
  expect(guardMainLaunch(carnet, agentCall('rucher:review', 'look'))).toBeUndefined();
  expect(guardMainLaunch(carnet, agentCall('fork', 'cache'))).toBeUndefined();
});

test('a plan or implement agent launches in the mode agent_start chose', () => {
  const carnet = setup();
  carnet.agents.start(SESSION, { name: 'cold-one', task: 't', kind: 'implement', context: 'cold' });
  carnet.agents.start(SESSION, { name: 'fork-one', task: 't', kind: 'plan', context: 'fork' });
  expect(guardMainLaunch(carnet, agentCall('rucher:implement', 'cold-one'))).toBeUndefined();
  expect(guardMainLaunch(carnet, agentCall('fork', 'cold-one'))).toBe(
    'cold-one is a Rucher implement agent: launch it with subagent_type the rucher implement agent (it started cold), not fork.',
  );
  expect(guardMainLaunch(carnet, agentCall('fork', 'fork-one'))).toBeUndefined();
  expect(guardMainLaunch(carnet, agentCall('rucher:plan', 'fork-one'))).toMatch(
    /launch it with subagent_type fork, not rucher:plan/,
  );
  expect(guardMainLaunch(carnet, agentCall('Plan', 'fork-one'))).toBe(
    builtInPlanDenied(claudeCodeDialect.launcher!),
  );
});

test('plan mode is denied only while a plan agent waits for its fork', () => {
  const carnet = setup();
  const enter = { session_id: SESSION, call: claudeCodeDialect.toolCall('EnterPlanMode', {}) };
  expect(guardMainLaunch(carnet, enter)).toBeUndefined();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  expect(guardMainLaunch(carnet, enter)).toMatch(
    /cache is a Rucher plan agent waiting for its fork/,
  );
  carnet.agents.pairSubagent(SESSION, 'id-cache', ['cache']);
  expect(guardMainLaunch(carnet, enter)).toBeUndefined();
});

test('each fork pairs to the agent its Agent call named, even launched out of order', () => {
  const carnet = setup();
  carnet.agents.start(SESSION, { name: 'first', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'second', task: 't', kind: 'implement' });
  expect(guardMainLaunch(carnet, agentCall('fork', 'second'))).toBeUndefined();
  expect(carnet.agents.pairSubagent(SESSION, 'id-helper', [], 'Explore')).toBeUndefined();
  expect(carnet.agents.pairSubagent(SESSION, 'id-2')?.name).toBe('second');
  expect(guardMainLaunch(carnet, agentCall('fork', 'first'))).toBeUndefined();
  expect(carnet.agents.pairSubagent(SESSION, 'id-1')?.name).toBe('first');
});

test('a subagent name pairs exactly, and the fallback skips blocked agents', () => {
  const carnet = setup();
  carnet.agents.start(SESSION, { name: 'waiting', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'blocker', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'named', task: 't', kind: 'implement' });
  carnet.agents.update(SESSION, 'waiting', { status: 'running', blockedOn: 'blocker' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-n', ['named'])?.name).toBe('named');
  expect(carnet.agents.pairSubagent(SESSION, 'id-b')?.name).toBe('blocker');
  expect(carnet.agents.pairSubagent(SESSION, 'id-x')).toBeUndefined();
});

test('a launch is refused in a session whose harness nothing can read', () => {
  const carnet = setup();
  carnet.sessions.create({
    id: 'other',
    kind: 'active',
    name: 'other',
    cwd: '/work',
    harness: 'unregistered',
  });
  const launch = { ...agentCall('fork', 'x'), session_id: 'other' };
  expect(guardMainLaunch(carnet, launch)).toMatch(/cannot read the tool calls/);
});

function writeRun(carnet: ReturnType<typeof withSession>['carnet'], run: unknown) {
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run }));
}

test('an empty run.allowed leaves a cold agent on the kind default', () => {
  const { carnet } = withSession();
  writeRun(carnet, { allowed: [], review: 'claude-code/haiku' });
  const created = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
  });
  expect(created.agent).toMatchObject({ harness: 'claude-code', model: 'haiku' });
});

test('the session picks in run.allowed, and the launch names why', () => {
  const { carnet } = withSession();
  writeRun(carnet, { allowed: ['claude-code/sonnet', 'claude-code/haiku'] });
  const created = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
    pick: { model: 'sonnet' },
  });
  expect(created.agent.model).toBe('sonnet');
  expect(created.sources.model).toBe('the session');
});

test('a pick outside run.allowed is refused, and no pick is too', () => {
  const { carnet } = withSession();
  writeRun(carnet, { allowed: ['claude-code/sonnet'] });
  const launch = (pick?: { model: string }) =>
    carnet.agents.create(SESSION, {
      name: pick ? 'out' : 'none',
      task: 't',
      kind: 'review',
      target: 'main',
      mission: 'Check it',
      pick,
    });
  expect(() => launch({ model: 'opus' })).toThrow(/not in run.allowed/);
  expect(() => launch()).toThrow(/Pick a run from run.allowed/);
});

test('what the person says wins over run.allowed', () => {
  const { carnet } = withSession();
  writeRun(carnet, { allowed: ['claude-code/sonnet'] });
  const created = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
    model: 'opus',
  });
  expect(created.agent.model).toBe('opus');
  expect(created.sources.model).toBe('launch');
});

test('what the person says wins over a step when run.allowed is set', () => {
  const { carnet } = withSession();
  writeRun(carnet, { allowed: ['claude-code/sonnet'] });
  const created = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
    model: 'opus',
    then: [{ kind: 'review', via: 'spawn', run: { model: 'haiku' } }],
  });
  expect(created.agent.model).toBe('opus');
  expect(created.sources.model).toBe('launch');
});

test('a pick said as harness/model keeps both parts', () => {
  const { carnet } = withSession();
  const created = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: 'Check it',
    pick: { model: 'claude-code/sonnet' },
  });
  expect(created.agent).toMatchObject({ harness: 'claude-code', model: 'sonnet' });
});
