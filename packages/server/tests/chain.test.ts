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
  const options = {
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
  };
  const start = async () => {
    const server = await startServer(options);
    const connected = await connectOrSpawn({
      socketPath: server.socketPath,
      clientInfo: { name: 'test' },
    });
    const stop = async () => {
      connected.close();
      await server.stop();
    };
    return { client: connected, stop };
  };
  const first = await start();
  const { client } = first;
  let stop = first.stop;
  cleanups.unshift(() => stop());
  const restart = async () => {
    await stop();
    const again = await start();
    stop = again.stop;
    return again.client;
  };
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  return { root, harness, client, session, restart };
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

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const IMPLEMENTED = `## Done

- carts expire

## Deviations

none

## Risks

none

## Commit message

Expire carts
`;

test('a then on agent.create runs from its job steps, its loop holding the target to the end', async () => {
  const { root, harness, client, session } = await boot();
  const runnerOf = (agent: number): FakeRunner =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;
  const finish = async (
    name: string,
    text: string,
    extra: Record<string, unknown> = {},
  ): Promise<EventPayload<'agent.done'>> => {
    const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(path, text);
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`,
    });
    return done;
  };
  const then = [{ kind: 'review', via: 'spawn', loop: { rounds: 2 }, run: 'claude-code' }] as const;

  const suggested = await client.request('launch.suggest', {
    session: session.id,
    kind: 'implement',
    mode: 'cold',
    task: 'Expire carts',
    then: [...then],
  });
  expect(suggested).toMatchObject({
    kind: 'implement',
    workflow: 'implement-review',
    problems: [],
  });

  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [...then],
  });
  const run = created.step!.run.id;
  expect(created.step).toMatchObject({ index: 0, current: true });
  expect(created.step!.run).toMatchObject({ name: 'implement-review' });
  const impl = created.agent.id;
  await until(() => runnerOf(impl)?.sent.length === 1, 'the implement brief');
  writeFileSync(join(runnerOf(impl).opts.cwd, 'ttl.ts'), 'export {};\n');
  expect((await finish('ttl', IMPLEMENTED)).status).toBe('apply');

  const review = await client.request('agent.create', {
    session: session.id,
    name: 'ttl-check',
    task: 'Review the carts',
    kind: 'review',
    job: run,
    mode: 'cold',
    mission: 'Review the cart expiry',
  });
  expect(review.agent).toMatchObject({ kind: 'review', target: 'ttl' });
  const reviewer = review.agent.id;
  await until(() => runnerOf(reviewer)?.sent.length === 1, 'the review brief');

  await finish('ttl-check', '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
  const sent = await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(sent).toMatchObject({ outcome: 'looping', round: { used: 1, rounds: 2 } });
  await expect(
    client.request('agent.promote', { session: session.id, agent: 'ttl', kind: 'plan' }),
  ).rejects.toThrow(/held by ttl-check/);
  await until(
    () => runnerOf(impl).sent.some((message) => message.text.includes('expiry never set')),
    'the findings sent back',
  );
  expect((await finish('ttl', IMPLEMENTED)).status).toBe('apply');

  await client.request('agent.modify', {
    session: session.id,
    agent: 'ttl-check',
    text: 'Check the expiry again',
  });
  await until(
    () =>
      runnerOf(reviewer).sent.some((message) => message.text.includes('Check the expiry again')),
    'the review again',
  );
  await finish('ttl-check', '## Verdict\n\nOne nit left.\n', {
    findings: [{ severity: 'suggestion', text: 'name the constant' }],
  });
  const triaged = await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: 1, decision: 'ignored', reason: 'fine as is' }],
  });
  expect(triaged.outcome).toBe('closed');
  const after = await client.request('agent.report', { session: session.id, agent: 'ttl' });
  expect(after.summary?.step?.run.status).toBe('done');
});

test('a step run survives launch.prepare then agent.create unchanged', async () => {
  const { root, client, session } = await boot();
  const then = [
    { kind: 'review', via: 'spawn', loop: { rounds: 1 }, run: 'claude-code/claude-sonnet-4-5' },
  ] as const;
  const { proposal: id } = await client.request('launch.request', {
    session: session.id,
    instruction: 'Expire carts',
  });
  const prepared = await client.request('launch.prepare', {
    session: session.id,
    proposal: id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [...then],
  });
  expect(prepared.proposal.fields?.then).toEqual([
    {
      kind: 'review',
      via: 'spawn',
      loop: { rounds: 1 },
      run: { harness: 'claude-code', model: 'claude-sonnet-4-5' },
    },
  ]);
  const created = await client.request('agent.create', {
    session: session.id,
    proposal: id,
    name: 'ttl',
  });
  expect(created.step!.run.name).toBe('implement-review');

  const path = join(root, 'ttl.md');
  writeFileSync(path, IMPLEMENTED);
  const done = next(client, 'agent.done', (payload) => payload.agent === 'ttl');
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'agent', name: 'ttl' },
    text: `call agent_done ${JSON.stringify({ name: 'ttl', report_path: path })}`,
  });
  await done;
  const review = await client.request('agent.create', {
    session: session.id,
    name: 'ttl-check',
    task: 'Review the carts',
    kind: 'review',
    job: created.step!.run.id,
    mode: 'cold',
    mission: 'Review the cart expiry',
  });
  expect(review).toMatchObject({ harness: 'claude-code', model: 'claude-sonnet-4-5' });
  expect(review.agent).toMatchObject({
    kind: 'review',
    harness: 'claude-code',
    model: 'claude-sonnet-4-5',
  });
});

test('three rounds, a stop and a server restart, then the reviewer is promoted in place', async () => {
  const booted = await boot();
  const { root, harness, session } = booted;
  let client = booted.client;
  const runnerOf = (agent: number): FakeRunner =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;
  let count = 0;
  const finish = async (name: string, text: string, extra: Record<string, unknown> = {}) => {
    const path = join(root, `${name}-${(count += 1)}.md`);
    writeFileSync(path, text);
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`,
    });
    return done;
  };
  const report = (agent: string) =>
    client.request('agent.report', { session: session.id, agent }).then((got) => got.summary!);

  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [{ kind: 'review', via: 'spawn', loop: { exhausted: 'promote implement' } }],
  });
  const job = created.step!.run.id;
  const impl = created.agent.id;
  await until(() => runnerOf(impl)?.sent.length === 1, 'the implement brief');
  const worktree = runnerOf(impl).opts.cwd;
  writeFileSync(join(worktree, 'ttl.ts'), 'export {};\n');
  await finish('ttl', IMPLEMENTED);

  const review = await client.request('agent.create', {
    session: session.id,
    name: 'ttl-check',
    task: 'Review the carts',
    kind: 'review',
    job,
    mode: 'cold',
    mission: 'Review the cart expiry',
  });
  const reviewer = review.agent.id;
  await until(() => runnerOf(reviewer)?.sent.length === 1, 'the review brief');
  const conversation = runnerOf(reviewer).id;

  for (const round of [1, 2, 3]) {
    await finish('ttl-check', '## Verdict\n\nOne gap.\n', {
      findings: [{ severity: 'blocking', text: `gap ${round}` }],
    });
    const sent = await client.request('findings.decide', {
      session: session.id,
      agent: 'ttl-check',
      decisions: [{ n: 1, decision: 'sent' }],
    });
    expect(sent).toMatchObject({ outcome: 'looping', round: { used: round, rounds: 3 } });
    await until(
      () => runnerOf(impl).sent.some((message) => message.text.includes(`gap ${round}`)),
      `round ${round}`,
    );
    if (round === 2) {
      await client.request('job.stop', { session: session.id, job });
      client = await booted.restart();
      await expect(
        client.request('agent.promote', {
          session: session.id,
          agent: 'ttl-check',
          kind: 'implement',
        }),
      ).rejects.toThrow(/held by ttl: job 1 loops, round 2 of 3/);
    }
    await finish('ttl', IMPLEMENTED);
    await client.request('agent.modify', {
      session: session.id,
      agent: 'ttl-check',
      text: `Look again ${round}`,
    });
    await until(
      () => runnerOf(reviewer).sent.some((message) => message.text.includes(`Look again ${round}`)),
      `the review after round ${round}`,
    );
  }

  await finish('ttl-check', '## Verdict\n\nStill one.\n', {
    findings: [{ severity: 'blocking', text: 'still open' }],
  });
  await client.request('findings.decide', {
    session: session.id,
    agent: 'ttl-check',
    decisions: [{ n: 1, decision: 'promoted' }],
  });
  expect((await report('ttl-check')).step).toMatchObject({
    run: { id: job, job: true },
    loop: { used: 3, rounds: 3, exhausted: 'promote implement' },
  });

  await client.request('agent.promote', {
    session: session.id,
    agent: 'ttl-check',
    kind: 'implement',
  });
  await until(
    () => runnerOf(reviewer).opts.cwd === worktree,
    'the reviewer back in the first worktree',
  );
  expect(runnerOf(reviewer).id).toBe(conversation);
  const { agents } = await client.request('agent.list', { session: session.id });
  expect(agents.map((agent) => agent.name)).toEqual(['ttl-check']);
  expect(agents[0]).toMatchObject({ id: reviewer, kind: 'implement', job, step: null });
});
