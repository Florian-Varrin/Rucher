import { SERVER_AGENT_RULES } from '@rucher/config';
import { HEAVY_COMMAND_RULE } from '@rucher/render';
import { dataSuffix } from '../src/data-home.ts';
import { notesPath, reportPath, sandboxesDirectory } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  agentCallContext,
  agentFence,
  type AgentEffect,
  type AgentRuntime,
  applyEffects,
  type Carnet,
  checkToolCall,
  createWorkspace,
  openWorkspaceCarnet,
  prepareAgentStart,
  prepareServerNew,
  registerHarness,
  scratchRoots,
  STOPPED_NOTE,
} from '../src/index.ts';
import { leadBriefText } from '../src/orchestrator.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { writePlacesText } from '@rucher/render';
import { tempDirectory } from './helpers.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function repo(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'develop');
  writeFileSync(join(path, 'README.md'), `${name}\n`);
  git(path, 'add', '.');
  git(path, 'commit', '-q', '-m', 'first');
  return path;
}

function serverSession(repos = 1): { carnet: Carnet; session: string; repos: string[] } {
  const root = tempDirectory('agent-runtime-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const paths = Array.from({ length: repos }, (_, index) => repo(root, `shop-${index}`));
  const workspace = createWorkspace('shop', { env, repos: paths });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, repos: paths };
}

const MISSION = 'Find where carts expire.';

test('a server launch of a worktree kind makes the worktree the main would have made', () => {
  const { carnet, session, repos } = serverSession();
  const head = git(repos[0]!, 'rev-parse', 'HEAD');
  const created = carnet.agents.create(session, {
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
    cold: true,
    mission: MISSION,
  });
  const worktree = created.agent.isolatedSpace!;
  expect(worktree.startsWith(join(carnet.workspace!.runDirectory, 'worktrees', 'cart'))).toBe(true);
  expect(existsSync(join(worktree, 'README.md'))).toBe(true);
  expect(git(worktree, 'branch', '--show-current')).toMatch(/^rucher\/cart\/expiry-[a-z0-9]{4}$/);
  expect(created.agent.providerData).toMatchObject({ baseCommit: head });
  expect(created.effects).toEqual([{ type: 'launch', agent: created.agent.id }]);
});

test('a failed server launch removes the worktree it made', () => {
  const { carnet, session, repos } = serverSession();
  carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'research' });
  expect(() =>
    carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement' }),
  ).toThrow();
  expect(git(repos[0]!, 'worktree', 'list').split('\n')).toHaveLength(1);
  expect(git(repos[0]!, 'branch', '--list', 'rucher/*')).toBe('');
});

test('a server worktree needs the repo named when the workspace has several', () => {
  const { carnet, session, repos } = serverSession(2);
  expect(() =>
    carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement' }),
  ).toThrow(/2 repos \(shop-0, shop-1\): name the repo/);
  const created = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    repo: 'shop-1',
  });
  expect(git(repos[1]!, 'worktree', 'list').split('\n')).toHaveLength(2);
  expect(created.agent.isolatedSpace).toBeTruthy();
});

test('an interactive session still asks the main for the worktree, and gets no effects', () => {
  const root = tempDirectory('agent-runtime-');
  const env: NodeJS.ProcessEnv = { RUCHER_HOME: join(root, 'rucher') };
  const workspace = createWorkspace('shop', { env, repos: [repo(root, 'shop')] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const session = '0360889d-99c7-4c8f-8447-50ce30696e5a';
  carnet.sessions.upsertFromHook({ session_id: session, cwd: root, source: 'startup' });
  expect(() =>
    carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement' }),
  ).toThrow(/git worktree add -b rucher\//);
  expect(
    carnet.agents.create(session, { name: 'look', task: 't', kind: 'research' }).effects,
  ).toEqual([]);
});

test('a cold start carries its contract and rules in the system prompt and its brief as first message', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 'Find where carts expire',
    kind: 'research',
    cold: true,
    mission: MISSION,
  });
  const start = prepareAgentStart(carnet, agent, carnet.sessions.require(session));
  const report = reportPath(carnet.workspace!, 'expiry', agent.id);
  expect(start.mode).toBe('cold');
  expect(start.systemAppend).toContain('Your contract (research):');
  expect(start.systemAppend).toContain(SERVER_AGENT_RULES);
  expect(start.systemAppend).toContain(HEAVY_COMMAND_RULE);
  expect(start.firstMessage()).toContain(MISSION);
  expect(start.firstMessage()).toContain(`Your report: ${report}`);
  expect(start.firstMessage()).not.toContain('## Contract');
  const temporary = join(
    scratchRoots(carnet.env)[0]!,
    `expiry-${agent.id}${dataSuffix(carnet.env)}`,
  );
  expect(start).toMatchObject({
    cwd: carnet.workspace!.runDirectory,
    access: 'read-only',
    roots: [report, notesPath(carnet.workspace!, 'expiry', agent.id), temporary],
    reportPath: report,
  });
  expect(start.firstMessage()).toContain('## Notes');
  expect(start.forkOf).toBeUndefined();
  expect(start.dirs).toEqual([...carnet.workspace!.repos.map((entry) => entry.path), temporary]);
  expect(carnet.events.read(session).at(-1)).toMatchObject({ type: 'briefed', agent: 'expiry' });
});

test('a link standing where the temporary folder goes is given to no one', () => {
  const { carnet, session, repos } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'research',
    cold: true,
    mission: MISSION,
  });
  const temporary = join(
    scratchRoots(carnet.env)[0]!,
    `expiry-${agent.id}${dataSuffix(carnet.env)}`,
  );
  mkdirSync(dirname(temporary), { recursive: true });
  symlinkSync(repos[0]!, temporary);
  const start = prepareAgentStart(carnet, agent, carnet.sessions.require(session));
  expect(start.temporary).toBeUndefined();
  expect(start.dirs).toEqual(repos);
  expect(start.roots).not.toContain(temporary);
  expect(start.roots).not.toContain(repos[0]);
});

test('a fork starts from the main conversation with its launch line', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 'Make carts expire',
    kind: 'implement',
    fork: true,
  });
  const main = carnet.sessions.require(session);
  const start = prepareAgentStart(carnet, agent, main);
  expect(start.mode).toBe('fork');
  expect(start.forkOf).toBe(main.id);
  expect(start.cwd).toBe(agent.isolatedSpace);
  expect(start.access).toBe('isolated');
  expect(start.dirs).toContain(carnet.workspace!.runDirectory);
  expect(start.firstMessage()).toContain('`agent_brief` with your name');
  expect(start.firstMessage()).toContain(SERVER_AGENT_RULES);
  expect(start.systemAppend).toContain('This is the Rucher session cart');
  expect(start.systemAppend.split(HEAVY_COMMAND_RULE)).toHaveLength(2);
  expect(prepareAgentStart(carnet, agent, main, { cold: true }).mode).toBe('cold');
});

test('the guard reads access and roots from the row, so a promotion moves the fence at once', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'plan',
    fork: true,
  });
  const report = reportPath(carnet.workspace!, 'expiry', agent.id);
  const write = (path: string) => {
    const { access, context } = agentCallContext(carnet, agent.id);
    return checkToolCall(access, { action: 'write-file', filePath: path }, context).allow;
  };
  const repoFile = join(carnet.workspace!.repos[0]!.path, 'cart.ts');
  expect(write(report)).toBe(true);
  expect(write(repoFile)).toBe(false);
  mkdirSync(dirname(report), { recursive: true });
  writeFileSync(report, '## Plan\n\n1. expire\n');
  carnet.agents.finishWith(session, 'expiry', { reportPath: report });
  carnet.agents.update(session, 'expiry', { status: 'review' });
  const promoted = carnet.agents.promoteWith(session, 'expiry', { kind: 'implement' });
  expect(promoted.effects).toEqual([
    {
      type: 'restart',
      agent: agent.id,
      message: [
        'You are now an implement agent: read your contract with `agent_brief`.',
        `Your report: ${report}`,
        `Your earlier report is kept in ${report.replace(/md$/, 'plan.md')}`,
      ].join('\n'),
    },
  ]);
  expect(write(join(promoted.agent.isolatedSpace!, 'cart.ts'))).toBe(true);
  expect(write(repoFile)).toBe(false);
});

test('an agent promoted to a plan is told its report, in the message and in its brief', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'probe',
    task: 't',
    kind: 'research',
    fork: true,
  });
  const report = reportPath(carnet.workspace!, 'probe', agent.id);
  const kept = report.replace(/md$/, 'research.md');
  mkdirSync(dirname(report), { recursive: true });
  writeFileSync(report, '## For the main\n\n- found\n');
  carnet.agents.finishWith(session, 'probe', { reportPath: report });
  carnet.agents.update(session, 'probe', { status: 'review' });
  const promoted = carnet.agents.promoteWith(session, 'probe', { kind: 'plan' });
  expect(promoted.effects).toEqual([
    {
      type: 'wake',
      agent: agent.id,
      message: [
        'You are now a plan agent: read your contract with `agent_brief`.',
        `Your report: ${report}`,
        `Your earlier report is kept in ${kept}`,
      ].join('\n'),
    },
  ]);
  const brief = renderBrief(carnet.brief(session, 'probe'));
  expect(brief).toContain(
    `## Report\n\nYour report: ${report}\nYour earlier report is kept in ${kept}`,
  );
  expect(brief).toContain('## Where you may write');
});

test('a promotion to a new agent closes the old runner and launches the new one', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'plan',
    fork: true,
  });
  carnet.agents.finishWith(session, 'expiry', {
    reportPath: reportPath(carnet.workspace!, 'expiry', agent.id),
  });
  carnet.agents.update(session, 'expiry', { status: 'review' });
  const promoted = carnet.agents.promoteWith(session, 'expiry', {
    kind: 'implement',
    cold: true,
    mission: 'Implement the plan',
  });
  expect(promoted.agent).toMatchObject({ name: 'expiry-2', kind: 'implement', context: 'cold' });
  expect(carnet.agents.require(session, 'expiry').status).toBe('closed');
  expect(promoted.effects).toEqual([
    { type: 'close', agent: agent.id },
    { type: 'launch', agent: promoted.agent.id },
  ]);
});

test('a new agent of a read-only kind takes the sandbox over', () => {
  const { carnet, session } = serverSession();
  const sandbox = join(sandboxesDirectory(carnet.workspace!), 'spike');
  const { agent } = carnet.agents.create(session, {
    name: 'probe',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'm',
    sandbox,
  });
  writeFileSync(join(sandbox, 'notes.txt'), 'kept');
  carnet.agents.finishWith(session, 'probe', {
    reportPath: reportPath(carnet.workspace!, 'probe', agent.id),
  });
  const promoted = carnet.agents.promoteWith(session, 'probe', { kind: 'plan' });
  expect(promoted.agent).toMatchObject({ name: 'probe-2', sandbox });
  expect(carnet.agents.require(session, 'probe').sandbox).toBeNull();
  expect(existsSync(join(sandbox, 'notes.txt'))).toBe(true);
});

test('a server promotes a cold agent in place, restarted with its new contract', () => {
  const { carnet, session } = serverSession();
  const sandbox = join(sandboxesDirectory(carnet.workspace!), 'spike');
  const { agent } = carnet.agents.create(session, {
    name: 'probe',
    task: 't',
    kind: 'research',
    cold: true,
    model: 'sonnet',
    mission: 'Probe it',
    sandbox,
  });
  carnet.agents.setHarnessRef(agent.id, 'sdk-1');
  carnet.agents.finishWith(session, 'probe', {
    reportPath: reportPath(carnet.workspace!, 'probe', agent.id),
  });
  carnet.agents.turnEnded(agent.id);
  const promoted = carnet.agents.promoteWith(session, 'probe', {
    kind: 'plan',
    mission: 'Plan the fix',
  });
  expect(promoted.agent).toMatchObject({
    id: agent.id,
    name: 'probe',
    kind: 'plan',
    context: 'cold',
    harnessRef: 'sdk-1',
    model: 'sonnet',
    mission: 'Plan the fix',
    sandbox,
  });
  expect(promoted.replaced).toBeUndefined();
  expect(promoted.effects).toMatchObject([{ type: 'restart', agent: agent.id }]);
  const brief = carnet.brief(session, 'probe');
  expect(brief).toMatchObject({ replacesEarlier: true });
  expect(brief.contract).toBeTruthy();
});

test('a promoted cold review reads its old mission as done, and whom it reviewed', () => {
  const { carnet, session } = serverSession();
  carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement' });
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md' });
  const review = carnet.agents.create(session, {
    name: 'expiry-check',
    task: 't',
    kind: 'review',
    target: 'expiry',
    cold: true,
    mission: 'Review the diff. Change nothing.',
  });
  carnet.agents.setHarnessRef(review.agent.id, 'sdk-1');
  carnet.agents.finishWith(session, 'expiry-check', {
    reportPath: '/tmp/check.md',
    findings: [{ severity: 'blocking', text: 'never expires' }],
  });
  carnet.agents.turnEnded(review.agent.id);
  carnet.findings.decide(session, 'expiry-check', [{ n: 1, decision: 'promoted' }]);
  carnet.agents.promoteWith(session, 'expiry-check', { kind: 'implement' });
  const text = renderBrief(carnet.brief(session, 'expiry-check'));
  expect(text).toContain(
    '## Goal\n\nNow, as implement: fix the findings listed below.\n\n### Former goal, as review: already done\n\nReview the diff.',
  );
  expect(text).toContain('From review expiry-check of expiry.');
  expect(text).toContain('target expiry (implement, closed)\ntask: t\nreport: ');
});

test('a server starts a new agent for a cold one when cold is asked', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, {
    name: 'probe',
    task: 't',
    kind: 'research',
    cold: true,
    mission: 'm',
  });
  carnet.agents.setHarnessRef(agent.id, 'sdk-1');
  carnet.agents.finishWith(session, 'probe', {
    reportPath: reportPath(carnet.workspace!, 'probe', agent.id),
  });
  carnet.agents.turnEnded(agent.id);
  const promoted = carnet.agents.promoteWith(session, 'probe', { kind: 'plan', cold: true });
  expect(promoted).toMatchObject({ replaced: 'probe', agent: { name: 'probe-2' } });
});

test('gestures return the wake the main would have sent', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'research' });
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md', hasQuestions: true });
  expect(carnet.agents.modify(session, 'expiry', 'Look at the cron too').effects).toEqual([
    { type: 'wake', agent: agent.id, message: 'Look at the cron too' },
  ]);
  carnet.agents.finishWith(session, 'expiry', {
    reportPath: '/tmp/expiry.md',
    blocked: { on: 'environment', cause: 'database down', tried: 'restart' },
  });
  const resumed = carnet.agents.step(session, { name: 'expiry', step: 'answered' });
  expect(resumed.effects).toEqual([
    { type: 'wake', agent: agent.id, message: expect.stringContaining('environment is fixed') },
  ]);
  const dropped = carnet.agents.step(session, { name: 'expiry', step: 'dropped' });
  expect(dropped.effects).toEqual([{ type: 'close', agent: agent.id }]);
});

test('findings sent back wake their target with the list, and the review closes', () => {
  const { carnet, session } = serverSession();
  const target = carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement' });
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md' });
  const review = carnet.agents.create(session, {
    name: 'expiry-check',
    task: 't',
    kind: 'review',
    target: 'expiry',
    fork: true,
  });
  carnet.agents.finishWith(session, 'expiry-check', {
    reportPath: '/tmp/check.md',
    findings: [{ severity: 'blocking', location: 'cart.ts:3', text: 'never expires', fix: 'ttl' }],
  });
  const decided = carnet.findings.decideAndClose(session, 'expiry-check', [
    { n: 1, decision: 'sent' },
  ]);
  expect(decided.outcome).toBe('closed');
  expect(decided.effects).toEqual([
    {
      type: 'wake',
      agent: target.agent.id,
      message: expect.stringContaining('1. [blocking] cart.ts:3: never expires'),
      compact: 'implement',
    },
    { type: 'close', agent: review.agent.id },
  ]);
  expect(carnet.agents.byId(target.agent.id)?.status).toBe('running');
  expect(decided.sent[0]?.deliveredAt).toBeNull();
  expect(carnet.findings.list(session, 'expiry-check')[0]?.deliveredAt).not.toBeNull();
});

test("an agent's turn end publishes its pending end, else notes it stopped", () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'research' });
  carnet.agents.setHarnessRef(agent.id, 'sdk-1');
  expect(carnet.agents.turnEnded(agent.id)?.note).toBe(STOPPED_NOTE);
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md' });
  expect(carnet.agents.byId(agent.id)).toMatchObject({
    status: 'running',
    pendingStatus: 'review',
  });
  expect(carnet.agents.turnEnded(agent.id)).toMatchObject({
    status: 'review',
    pendingStatus: null,
  });
  expect(carnet.agents.turnEnded(agent.id)).toBeUndefined();
});

test('the runtime carries effects out in order', async () => {
  const calls: string[] = [];
  const runtime: AgentRuntime = {
    launch: async (agent) => void calls.push(`launch ${agent}`),
    wake: async (agent, message) => void calls.push(`wake ${agent} ${message}`),
    restart: async (agent, message) => void calls.push(`restart ${agent} ${message}`),
    close: async (agent) => void calls.push(`close ${agent}`),
    interrupt: () => Promise.resolve(),
    compact: () => Promise.resolve(),
    passOn: () => Promise.resolve(),
    held: () => Promise.resolve(),
    blocked: () => Promise.resolve(),
    enqueueMain: () => undefined,
  };
  const effects: AgentEffect[] = [
    { type: 'close', agent: 1 },
    { type: 'launch', agent: 1 },
    { type: 'wake', agent: 2, message: 'go' },
    { type: 'restart', agent: 3, message: 'moved' },
  ];
  await applyEffects(runtime, effects);
  expect(calls).toEqual(['close 1', 'launch 1', 'wake 2 go', 'restart 3 moved']);
});

test('a failed interrupt does not leave the next agents running', async () => {
  const stopped: number[] = [];
  const runtime = {
    interrupt: (agent: number) => {
      stopped.push(agent);
      return agent === 1 ? Promise.reject(new Error('gone')) : Promise.resolve();
    },
  } as unknown as AgentRuntime;
  const effects = [1, 2, 3].map((agent) => ({ type: 'interrupt' as const, agent }));
  await expect(applyEffects(runtime, effects)).rejects.toThrow('gone');
  expect(stopped).toEqual([1, 2, 3]);
});

test("a reviewer that takes over its target's worktree is asked no repo", () => {
  const { carnet, session } = serverSession(2);
  const { agent: target } = carnet.agents.create(session, {
    name: 'expiry',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: MISSION,
    repo: 'shop-0',
  });
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md' });
  carnet.agents.create(session, {
    name: 'expiry-check',
    task: 't',
    kind: 'review',
    target: 'expiry',
    cold: true,
    mission: MISSION,
  });
  carnet.agents.finishWith(session, 'expiry-check', {
    reportPath: '/tmp/expiry-check.md',
    findings: [{ severity: 'blocking', text: 'never expires' }],
  });
  carnet.findings.decideAndClose(session, 'expiry-check', [{ n: 1, decision: 'promoted' }]);
  const pick = { type: 'promote' as const, kind: 'implement' };
  const outcome = carnet.agents.next(session, 'expiry-check', pick, undefined, {
    forkUnavailable: null,
  });
  expect(outcome.open).toBeUndefined();
  expect(carnet.agents.list(session).map((agent) => agent.isolatedSpace)).toContain(
    target.isolatedSpace,
  );
});

test('a read-only agent is told the same places by its brief and both refusals', () => {
  const { carnet, session } = serverSession();
  const places = (name: string, sandbox?: true) => {
    const { agent } = carnet.agents.create(session, {
      name,
      task: 't',
      kind: 'research',
      fork: true,
      sandbox,
    });
    const { access, context } = agentCallContext(carnet, agent.id);
    const reason = (roots: string[] | undefined) => {
      const call = { action: 'write-file' as const, filePath: '/etc/x' };
      const verdict = checkToolCall(access, call, { ...context, roots });
      return verdict.allow ? '' : verdict.reason;
    };
    return {
      agent,
      writes: carnet.brief(session, name).writes!,
      brief: renderBrief(carnet.brief(session, name)),
      fence: reason(context.roots),
      contract: reason(undefined),
    };
  };
  const boxed = places('spike', true);
  const folder = join(sandboxesDirectory(carnet.workspace!), 'spike');
  expect(boxed.agent.sandbox).toBe(folder);
  expect(existsSync(folder)).toBe(true);
  expect(agentFence(carnet, boxed.agent).cwd).toBe(folder);
  const plain = places('look');
  const temporary = join(
    scratchRoots(carnet.env)[0]!,
    `look-${plain.agent.id}${dataSuffix(carnet.env)}`,
  );
  expect(boxed.writes).toMatchObject({ sandbox: folder, temporary: undefined });
  expect(plain.writes).toMatchObject({ temporary });
  for (const { agent, writes, brief, fence, contract } of [boxed, plain]) {
    const text = writePlacesText(writes);
    expect(text).toContain(reportPath(carnet.workspace!, agent.name, agent.id));
    expect(text).toContain(notesPath(carnet.workspace!, agent.name, agent.id));
    for (const told of [brief, fence, contract]) expect(told).toContain(text);
  }
  expect(plain.brief).toContain('it is removed once you are closed');
  expect(boxed.brief).not.toContain('it is removed once you are closed');
  const { access, context } = agentCallContext(carnet, plain.agent.id);
  const inTemporary = { action: 'write-file' as const, filePath: join(temporary, 'a.ts') };
  expect(checkToolCall(access, inTemporary, context).allow).toBe(true);
});

test('a made sandbox takes a number when its folder exists, and goes when the agent closes', () => {
  const { carnet, session } = serverSession();
  const taken = join(sandboxesDirectory(carnet.workspace!), 'spike');
  mkdirSync(taken, { recursive: true });
  const { agent } = carnet.agents.create(session, {
    name: 'spike',
    task: 't',
    kind: 'research',
    fork: true,
    sandbox: true,
  });
  expect(agent.sandbox).toBe(`${taken}-2`);
  expect(carnet.agents.drop(session, 'spike').sandboxRemoved).toBe(true);
  expect(existsSync(`${taken}-2`)).toBe(false);
  expect(existsSync(taken)).toBe(true);
});

test('a kind that writes code gets no sandbox, and keeps no worktree', () => {
  const { carnet, session, repos } = serverSession();
  const worktrees = () => git(repos[0]!, 'worktree', 'list').split('\n').length;
  const before = worktrees();
  expect(() =>
    carnet.agents.create(session, {
      name: 'expiry',
      task: 't',
      kind: 'implement',
      fork: true,
      sandbox: true,
    }),
  ).toThrow('Only a read-only agent gets a sandbox');
  expect(worktrees()).toBe(before);
  expect(carnet.agents.get(session, 'expiry')).toBeUndefined();
  expect(existsSync(join(sandboxesDirectory(carnet.workspace!), 'expiry'))).toBe(false);
});

test('a sandboxed review is told its contract write limits do not apply there', () => {
  const { carnet, session } = serverSession();
  carnet.agents.create(session, { name: 'expiry', task: 't', kind: 'implement', fork: true });
  carnet.agents.finishWith(session, 'expiry', { reportPath: '/tmp/expiry.md' });
  const { agent } = carnet.agents.create(session, {
    name: 'expiry-check',
    task: 't',
    kind: 'review',
    target: 'expiry',
    fork: true,
    sandbox: true,
  });
  const text = renderBrief(carnet.brief(session, 'expiry-check'));
  expect(text).toContain(`the sandbox ${agent.sandbox}`);
  expect(text).toContain(
    "Your contract's limits on Write and on shell commands that write do not apply inside these places.",
  );
});

test('a Claude agent and a Grok agent of a two-repo workspace get the same repo list', () => {
  const { carnet, session, repos } = serverSession(2);
  registerHarness({
    id: 'grok-build',
    displayName: 'Grok Build',
    toolCall: () => ({ action: 'other' }),
    temporaryRoots: () => [tempDirectory('grok-')],
    nativeInstructionFiles: ['AGENTS.md', 'CLAUDE.md'],
    appendsRepoContext: true,
    hookContextLimit: 1,
  });
  writeFileSync(join(repos[0]!, 'AGENTS.md'), 'api rules stay in the repo\n');
  writeFileSync(join(repos[1]!, 'CLAUDE.md'), 'web rules stay in the repo\n');
  const { agent } = carnet.agents.create(session, {
    name: 'look',
    task: 't',
    kind: 'research',
    cold: true,
    mission: MISSION,
  });
  const main = carnet.sessions.require(session);
  const listed = [
    `- ${carnet.workspace!.repos[0]!.name}: ${join(repos[0]!, 'AGENTS.md')}`,
    `- ${carnet.workspace!.repos[1]!.name}: ${join(repos[1]!, 'CLAUDE.md')}`,
  ];
  const claude = prepareAgentStart(carnet, { ...agent, harness: 'claude-code' }, main).systemAppend;
  const grok = prepareAgentStart(carnet, { ...agent, harness: 'grok-build' }, main).systemAppend;
  for (const line of listed) {
    expect(claude).toContain(line);
    expect(grok).toContain(line);
  }
  expect(claude).not.toContain('api rules stay in the repo');
  expect(grok).not.toContain('web rules stay in the repo');
});

test('agents of a job with a destination read its folder and never write in it', () => {
  const { carnet, session, repos } = serverSession(2);
  writeFileSync(join(repos[0]!, 'AGENTS.md'), 'rules\n');
  git(repos[0]!, 'add', '.');
  git(repos[0]!, 'commit', '-q', '-m', 'rules');
  const { agent } = carnet.agents.create(session, {
    name: 'look',
    task: 'look',
    kind: 'research',
    cold: true,
    mission: MISSION,
    destination: { name: 'feature/cart', from: 'develop', repos: ['shop-0'] },
  });
  const main = carnet.sessions.require(session);
  const start = prepareAgentStart(carnet, agent, main);
  const folder = git(repos[0]!, 'worktree', 'list', '--porcelain')
    .split('\n\n')
    .find((block) => block.includes('branch refs/heads/feature/cart'))!
    .split('\n')[0]!
    .slice('worktree '.length);
  expect(start.dirs).toContain(folder);
  expect(start.roots).not.toContain(folder);
  const message = start.firstMessage();
  expect(message).toContain('The job works on branch feature/cart');
  expect(message).toContain(`${folder}, not the main folder ${repos[0]}`);
  expect(message).toContain(`not part of the destination, read its main folder ${repos[1]}`);
  const { access, context } = agentCallContext(carnet, agent.id);
  const write = checkToolCall(
    access,
    { action: 'write-file', filePath: join(folder, 'README.md'), cwd: folder },
    context,
  );
  expect(write.allow).toBe(false);
  expect(leadBriefText(carnet, agent)).toContain(folder);
  expect(start.systemAppend).toContain(join(folder, 'AGENTS.md'));
  expect(start.systemAppend).not.toContain(join(repos[0]!, 'AGENTS.md'));
});
