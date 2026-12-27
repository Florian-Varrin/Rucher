import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace } from '@rucher/core';
import type { Client, EventName, EventPayload } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { startServer } from '../src/index.ts';
import { fakeHarness, type FakeRunner } from './fake-harness.ts';
import { roomy } from './roomy.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot() {
  const root = mkdtempSync(join(tmpdir(), 'rucher-chain-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: root,
    HOME: root,
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'repos', 'shop-api');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: repo,
      stdio: 'ignore',
    });
  git('init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  createWorkspace('shop', { repos: [repo], env });
  const harness = fakeHarness();
  const server = await startServer({
    env,
    version: '0.0.0-test',
    harness: () => harness,
    history: () => Promise.resolve({ messages: [], start: 0, total: 0 }),
    socketPath: join(root, 'run', 'server.sock'),
    pollMs: 20,
    idleMinutes: 0,
    decider: roomy,
    closeTimeoutMs: 1_000,
    log: { path: join(root, 'server.log'), write: () => undefined },
  });
  cleanups.unshift(() => server.stop());
  const client = await connectOrSpawn({
    socketPath: server.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  return { root, harness, client, session };
}

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

function reportIn(roots: readonly string[], name: string, id: number): string {
  return roots.find((root) => root.endsWith(`${name}-${id}.md`))!;
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function scripted(
  root: string,
  harness: ReturnType<typeof fakeHarness>,
  client: Client,
  session: string,
) {
  const runnerOf = (agent: number): FakeRunner =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;

  // The agent's last turn: a scripted agent_done once it is woken.
  const finish = async (
    name: string,
    body: string,
    extra: Record<string, unknown> = {},
  ): Promise<EventPayload<'agent.done'>> => {
    const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(path, body);
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`,
    });
    return done;
  };
  return { runnerOf, finish };
}

const PLAN = `## Understanding

Carts never expire.

## Plan

1. Add an expiry to carts.

## Decisions

1. How long does a cart live?
`;

const IMPLEMENTED = `## Done

- carts expire

## Deviations

none

## Risks

none

## Commit message

Expire carts
`;

test('a chain runs from plan to review through the protocol alone', async () => {
  const { root, harness, client, session } = await boot();
  const { runnerOf, finish } = scripted(root, harness, client, session.id);

  const then = [
    { kind: 'implement', via: 'promote' },
    { kind: 'review', via: 'spawn', loop: {} },
  ] as const;
  const proposal = await client.request('launch.suggest', {
    session: session.id,
    kind: 'plan',
    then: [...then],
    mode: 'cold',
    task: 'Expire carts after a day',
  });
  expect(proposal).toMatchObject({ kind: 'plan', problems: [] });
  expect(proposal.name).toBe('expire-carts-day');

  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts after a day',
    kind: 'plan',
    then: [...then],
    mode: 'cold',
    mission: proposal.mission!,
  });
  const ttl = created.agent.id;
  const run = created.step!.run.id;
  expect(created.step).toMatchObject({ index: 0, current: true });
  await until(() => runnerOf(ttl)?.sent.length === 1, 'the plan brief');

  expect(
    (
      await finish('ttl', PLAN, {
        questions: [{ text: 'How long does a cart live?', recommendation: 'A day' }],
      })
    ).status,
  ).toBe('answer');
  const answered = await client.request('questions.answer', {
    session: session.id,
    agent: 'ttl',
    answers: [{ n: 1, answer: 'A day' }],
  });
  expect(answered.agent.status).toBe('review');

  const planning = runnerOf(ttl);
  const promoted = await client.request('agent.promote', {
    session: session.id,
    agent: 'ttl',
    kind: 'implement',
  });
  expect(promoted.mode).toBe('cold');
  expect(promoted.replaced).toBeUndefined();
  expect(promoted.agent).toMatchObject({ id: ttl, name: 'ttl', kind: 'implement' });
  const impl = ttl;
  await until(
    () => runnerOf(impl).opts.access === 'isolated',
    'the implement agent in the worktree',
  );
  expect(planning.closed).toBe(true);
  expect(runnerOf(impl).resumed).toBe(planning.id);
  writeFileSync(join(runnerOf(impl).opts.cwd, 'ttl.ts'), 'export {};\n');
  expect((await finish('ttl', IMPLEMENTED)).status).toBe('apply');

  const reviewProposal = await client.request('launch.suggest', {
    session: session.id,
    kind: 'review',
    job: run,
    mode: 'cold',
    task: 'Review the cart expiry',
    attachments: [{ type: 'deliverable', agent: 'ttl', section: 'plan' }],
  });
  expect(reviewProposal).toMatchObject({ kind: 'review', problems: [] });
  expect(reviewProposal.mission).toContain('the plan of ttl');
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'ttl-check',
    task: 'Review the cart expiry',
    kind: 'review',
    job: run,
    mode: 'cold',
    mission: reviewProposal.mission!,
    attachments: [{ type: 'deliverable', agent: 'ttl', section: 'plan' }],
  });
  expect(review.agent).toMatchObject({ kind: 'review', target: 'ttl' });
  expect(review.step).toMatchObject({ index: 2, current: true });
  const reviewer = review.agent.id;
  await until(() => runnerOf(reviewer)?.sent.length === 1, 'the review brief');
  expect(runnerOf(reviewer).sent[0]?.text).toContain('1. Add an expiry to carts.');

  await finish('ttl-check', '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', location: 'cart.ts:3', text: 'expiry never set' }],
  });
  const decided = await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(decided).toMatchObject({ outcome: 'looping', round: { used: 1 } });
  const woken = runnerOf(impl);
  await until(() => woken.sent.length === 1, 'the findings sent back');
  expect(woken.sent[0]?.text).toContain('1. [blocking] cart.ts:3: expiry never set');
  expect((await finish('ttl', IMPLEMENTED)).status).toBe('apply');

  const back = await client.request('agent.report', { session: session.id, agent: 'ttl-check' });
  expect(back.summary?.step).toMatchObject({ current: true });
  await client.request('agent.modify', {
    session: session.id,
    agent: 'ttl-check',
    text: 'Check the expiry again',
  });
  const again = runnerOf(reviewer);
  await until(() => again.sent.length === 1, 'the review again');
  expect(again.sent[0]?.text).toContain('Check the expiry again');
  expect(again.sent[0]?.text).toContain('what changed since your findings');
  await finish('ttl-check', '## Verdict\n\nOne nit left.\n', {
    findings: [{ severity: 'suggestion', text: 'name the constant' }],
  });
  const { findings } = await client.request('findings.list', {
    session: session.id,
    agent: 'ttl-check',
  });
  expect(findings.map((finding) => finding.text)).toEqual(['name the constant']);
  const triaged = await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: findings[0]!.n, decision: 'ignored', reason: 'fine as is' }],
  });
  expect(triaged.outcome).toBe('closed');

  await client.request('agent.close', { session: session.id, agent: 'ttl', reason: 'merged' });
  const { workspaces } = await client.request('state.snapshot', { workspace: 'shop' });
  const agents = workspaces[0]!.sessions.find((one) => one.id === session.id)?.agents ?? [];
  expect(agents.filter((agent) => agent.status !== 'closed')).toEqual([]);
  expect(runnerOf(impl).closed && runnerOf(reviewer).closed).toBe(true);
});

test('a cold reviewer promoted after its last round keeps its conversation', async () => {
  const { root, harness, client, session } = await boot();
  const { runnerOf, finish } = scripted(root, harness, client, session.id);
  const request = { session: session.id, mode: 'cold' as const };

  const created = await client.request('agent.create', {
    ...request,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    model: 'sonnet',
    mission: 'Expire carts',
    then: [{ kind: 'review', via: 'spawn', loop: { rounds: 1, exhausted: 'promote implement' } }],
  });
  const ttl = created.agent.id;
  await until(() => runnerOf(ttl)?.sent.length === 1, 'the implement brief');
  writeFileSync(join(runnerOf(ttl).opts.cwd, 'ttl.ts'), 'export {};\n');
  await finish('ttl', IMPLEMENTED);

  const review = await client.request('agent.create', {
    ...request,
    name: 'ttl-check',
    task: 'Review the expiry',
    kind: 'review',
    job: created.step!.run.id,
    model: 'opus',
    mission: 'Review it',
  });
  const reviewer = review.agent.id;
  await until(() => runnerOf(reviewer)?.sent.length === 1, 'the review brief');
  const reviewing = runnerOf(reviewer);
  const gap = { findings: [{ severity: 'blocking', text: 'expiry never set' }] };
  await finish('ttl-check', '## Verdict\n\nOne gap.\n', gap);
  await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await until(() => runnerOf(ttl).sent.length === 1, 'the findings sent back');
  await finish('ttl', IMPLEMENTED);
  await client.request('agent.modify', {
    session: session.id,
    agent: 'ttl-check',
    text: 'Check again',
  });
  await finish('ttl-check', '## Verdict\n\nStill open.\n', gap);
  const { findings } = await client.request('findings.list', {
    session: session.id,
    agent: 'ttl-check',
  });
  await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: findings[0]!.n, decision: 'promoted' }],
  });

  const promoted = await client.request('agent.promote', {
    session: session.id,
    agent: 'ttl-check',
    kind: 'implement',
  });
  expect(promoted.replaced).toBeUndefined();
  expect(promoted.agent).toMatchObject({ id: reviewer, name: 'ttl-check', kind: 'implement' });
  await until(() => runnerOf(reviewer).sent.length === 1, 'the promotion message');
  const fixing = runnerOf(reviewer);
  expect(fixing).not.toBe(reviewing);
  expect(fixing.resumed).toBe(reviewing.id);
  expect(fixing.opts).toMatchObject({
    cwd: runnerOf(ttl).opts.cwd,
    access: 'isolated',
    model: 'opus',
  });
  expect(fixing.opts.roots).toContain(fixing.opts.cwd);
  expect(fixing.opts.systemAppend).toContain('Your contract (implement)');
  expect(fixing.sent[0]?.text).toContain('You are now an implement agent');
  const report = reportIn(fixing.opts.roots, 'ttl-check', reviewer);
  expect(fixing.sent[0]?.text).toContain(`Your report: ${report}\n`);
  expect(fixing.sent[0]?.text).toContain(
    `Your earlier report is kept in ${report.replace(/md$/, 'review.md')}`,
  );
});

test("a cold agent promoted in place resumes at its step's effort", async () => {
  const { root, harness, client, session } = await boot();
  const { runnerOf, finish } = scripted(root, harness, client, session.id);
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'plan',
    mode: 'cold',
    effort: 'low',
    mission: 'Plan the expiry',
    then: [{ kind: 'implement', via: 'promote', run: { effort: 'high' } }],
  });
  await until(() => runnerOf(agent.id)?.sent.length === 1, 'the plan brief');
  const planning = runnerOf(agent.id);
  expect(planning.opts.effort).toBe('low');
  await finish('ttl', PLAN);

  const promoted = await client.request('agent.promote', {
    session: session.id,
    agent: 'ttl',
    kind: 'implement',
  });
  expect(promoted.agent.id).toBe(agent.id);
  await until(() => runnerOf(agent.id).sent.length === 1, 'the promotion message');
  expect(runnerOf(agent.id).resumed).toBe(planning.id);
  expect(runnerOf(agent.id).opts.effort).toBe('high');
});

test('a promotion that failed to resume is told ahead of the next message', async () => {
  const { root, harness, client, session } = await boot();
  const { runnerOf, finish } = scripted(root, harness, client, session.id);
  const { agent } = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the expiry',
  });
  await until(() => runnerOf(agent.id)?.sent.length === 1, 'the plan brief');
  const planning = runnerOf(agent.id);
  await finish('ttl', PLAN);
  const noted = async (pattern: RegExp) => {
    for (let i = 0; i < 300; i++) {
      const { workspaces } = await client.request('state.snapshot', { workspace: 'shop' });
      const rows = workspaces[0]!.sessions.find((one) => one.id === session.id)?.agents ?? [];
      if (pattern.test(rows.find((row) => row.id === agent.id)?.note ?? '')) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no note ${pattern}`);
  };
  const say = (text: string) =>
    client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name: 'ttl' },
      text,
    });

  harness.startError = new Error('no such conversation');
  await client.request('agent.promote', { session: session.id, agent: 'ttl', kind: 'implement' });
  await noted(/did not restart: no such conversation/);

  harness.startError = undefined;
  harness.streamError = new Error('process gone');
  harness.deathReported = true;
  await say('go on');
  await noted(/did not resume: process gone/);

  harness.streamError = undefined;
  await say('go on');
  await until(() => runnerOf(agent.id).sent.length === 1, 'the message');
  const resumed = runnerOf(agent.id);
  expect(resumed.resumed).toBe(planning.id);
  expect(resumed.sent[0]?.text).toMatch(/^You are now an implement agent[\s\S]*go on$/);
  const report = reportIn(resumed.opts.roots, 'ttl', agent.id);
  expect(resumed.sent[0]?.text).toContain(`Your report: ${report}\n`);
  expect(resumed.sent[0]?.text).toContain(
    `Your earlier report is kept in ${report.replace(/md$/, 'plan.md')}`,
  );

  await say('again');
  await until(() => resumed.sent.length === 2, 'the next message');
  expect(resumed.sent[1]?.text).toBe('again');
});
