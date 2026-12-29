import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import { createWorkspace, openCarnetStore } from '@rucher/core';
import { rucherPaths } from '@rucher/system';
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
  const root = mkdtempSync(join(tmpdir(), 'rucher-next-'));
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
  mkdirSync(join(rucherPaths(env).config, 'kinds'), { recursive: true });
  writeFileSync(
    join(rucherPaths(env).config, 'kinds', 'verify.md'),
    '---\nextends: research\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nVerify the work of your target.\n',
  );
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

const CHECKED = '## For the main\n\nThe expiry is never set.\n';

test('an inline chain with a generic loop runs to its end through agent.next only', async () => {
  const { root, harness, client, session } = await boot();
  const runnerOf = (agent: number): FakeRunner =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === agent)!;
  const finish = async (name: string, text: string): Promise<void> => {
    const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
    writeFileSync(path, text);
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    await client.request('chat.send', {
      session: session.id,
      target: { to: 'agent', name },
      text: `call agent_done ${JSON.stringify({ name, report_path: path })}`,
    });
    await done;
  };
  const options = async (agent: string) =>
    (await client.request('agent.report', { session: session.id, agent })).summary!.options;
  const pick = async (agent: string, type: string, extra: Record<string, unknown> = {}) => {
    const option = (await options(agent)).find((item) => item.type === type);
    expect(option, `${type} on ${agent}`).toBeDefined();
    return client.request('agent.next', {
      session: session.id,
      agent,
      option: option!,
      ...extra,
    });
  };

  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
  });
  const impl = created.agent.id;
  await until(() => runnerOf(impl)?.sent.length === 1, 'the implement brief');
  writeFileSync(join(runnerOf(impl).opts.cwd, 'ttl.ts'), 'export {};\n');
  await finish('ttl', IMPLEMENTED);

  const afterImpl = await options('ttl');
  expect(afterImpl[0]).toMatchObject({ type: 'spawn', kind: 'verify', recommended: true });
  const spawned = await pick('ttl', 'spawn');
  expect(spawned).toMatchObject({ open: 'proposal' });
  const snapshot = await client.request('state.snapshot', {});
  const proposal = snapshot.workspaces
    .flatMap((workspace) => workspace.sessions)
    .flatMap((item) => item.proposals)
    .find((item) => item.id === spawned.proposal)!;
  expect(proposal.fields).toMatchObject({ kind: 'verify', job: created.step!.run.id });
  const launched = await client.request('agent.create', {
    session: session.id,
    proposal: proposal.id,
    name: proposal.fields!.name,
  });
  expect(launched.agent).toMatchObject({ kind: 'verify', target: 'ttl' });
  const check = launched.agent.name;
  const checker = launched.agent.id;
  await until(() => runnerOf(checker)?.sent.length === 1, 'the verify brief');
  // A woken turn left open: ended, it would close the verifier the test closes.
  const asked = next(client, 'permission.requested', () => true);
  await client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'ask hold on',
  });
  await asked;

  for (const round of [1, 2]) {
    await finish(check, CHECKED);
    const sendBack = (await options(check)).find((item) => item.type === 'send-back');
    expect(sendBack).toMatchObject({
      target: 'ttl',
      round: { used: round - 1, rounds: 2 },
    });
    const sent = await pick(check, 'send-back', { text: `round ${round}: set the expiry` });
    expect(sent.done).toContain(`round ${round} of 2`);
    await until(
      () =>
        runnerOf(impl).sent.some((message) =>
          message.text.includes(`round ${round}: set the expiry`),
        ),
      'the round sent back',
    );
    await expect(
      client.request('agent.promote', { session: session.id, agent: 'ttl', kind: 'plan' }),
    ).rejects.toThrow(/held by/);
    await finish('ttl', IMPLEMENTED);
    const held = await options('ttl');
    expect(held.map((item) => item.type)).toEqual(['back', 'close', 'later']);
    expect(held[0]).toMatchObject({
      target: check,
      round: { used: round, rounds: 2 },
      label: `Back to ${check} (round ${round} of 2)`,
    });
    await pick('ttl', 'back');
    await until(
      () => runnerOf(checker).sent.some((message) => message.text.includes('`ttl` handed in')),
      'the verify again',
    );
  }

  await finish(check, CHECKED);
  const last = await options(check);
  expect(last.map((item) => item.type)).not.toContain('send-back');
  await pick(check, 'close');
  const run = (await client.request('agent.report', { session: session.id, agent: 'ttl' })).summary!
    .step!.run;
  expect(run.status).toBe('done');
});

async function agentDone(
  client: Client,
  session: string,
  root: string,
  name: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(path, text);
  const done = next(client, 'agent.done', (payload) => payload.agent === name);
  await client.request('chat.send', {
    session,
    target: { to: 'agent', name },
    text: `call agent_done ${JSON.stringify({ name, report_path: path, ...extra })}`,
  });
  await done;
}

const mainRunner = (harness: ReturnType<typeof fakeHarness>): FakeRunner =>
  harness.runners.find((runner) => !runner.opts.agent)!;

test('an inject picked on a finished agent injects, closes it and asks the main to summarize', async () => {
  const { root, harness, client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'digest',
    task: 'How do carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'How do carts expire',
  });
  await until(() => harness.runners.some((runner) => runner.opts.agent), 'the research agent');
  await agentDone(client, session.id, root, 'digest', '## For the main\n\nThey never do.\n');
  const options = (await client.request('agent.report', { session: session.id, agent: 'digest' }))
    .summary!.options;
  expect(options.map((item) => item.type)).toEqual([
    'inject',
    'summarize',
    'promote',
    'promote',
    'close',
    'later',
  ]);
  const summarize = options.find((item) => item.type === 'summarize')!;
  const result = await client.request('agent.next', {
    session: session.id,
    agent: 'digest',
    option: summarize,
  });
  expect(result.done).toMatch(/^digest injected/);
  const list = await client.request('agent.list', { session: session.id });
  expect(list.agents).toEqual([]);
  await until(
    () =>
      mainRunner(harness).sent.some((message) => message.text.includes('Summarize what digest')),
    'the summarize message',
  );
  await expect(
    client.request('agent.next', {
      session: session.id,
      agent: 'digest',
      option: { type: 'close' },
    }),
  ).rejects.toThrow();
});

test('an option that is not offered is refused, and a later after an agent waits for it', async () => {
  const { root, harness, client, session } = await boot();
  for (const name of ['first', 'second']) {
    await client.request('agent.create', {
      session: session.id,
      name,
      task: `Look at ${name}`,
      kind: 'research',
      mode: 'cold',
      mission: `Look at ${name}`,
    });
  }
  await until(() => harness.runners.filter((runner) => runner.opts.agent).length === 2, 'both');
  await agentDone(client, session.id, root, 'first', '## For the main\n\nDone.\n');
  const options = (await client.request('agent.report', { session: session.id, agent: 'first' }))
    .summary!.options;
  expect(options.find((item) => item.type === 'later-after')).toMatchObject({
    after: 'second',
    label: 'Later, after second',
  });
  await expect(
    client.request('agent.next', {
      session: session.id,
      agent: 'first',
      option: { type: 'apply' },
    }),
  ).rejects.toThrow(/not one of the options/);
  await client.request('agent.next', {
    session: session.id,
    agent: 'first',
    option: { type: 'later-after', after: 'second' },
  });
  const first = (await client.request('agent.list', { session: session.id })).agents.find(
    (agent) => agent.name === 'first',
  )!;
  expect(first).toMatchObject({ later: 'after', laterAfter: 'second', blockedOn: 'second' });
  await agentDone(client, session.id, root, 'second', '## For the main\n\nDone.\n');
  const recalled = (await client.request('agent.list', { session: session.id })).agents.find(
    (agent) => agent.name === 'first',
  )!;
  expect(recalled.recalled).toBe(true);
});

test('a round of findings launches the agents it routed to and asks the main for the fixes in main', async () => {
  const { root, harness, client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'audit',
    task: 'Review the carts',
    kind: 'review',
    target: 'main',
    mode: 'cold',
    mission: 'Review the carts',
  });
  await until(() => harness.runners.some((runner) => runner.opts.agent), 'the review');
  await agentDone(client, session.id, root, 'audit', '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set', location: 'src/cart.ts:3' },
      { severity: 'to_fix', text: 'rename the constant', fix: 'call it TTL' },
    ],
  });
  const result = await client.request('findings.decide', {
    session: session.id,
    agent: 'audit',
    decisions: [
      { n: 1, decision: 'spawned', agent: 'fix-cart', kind: 'implement' },
      { n: 2, decision: 'fixed' },
    ],
  });
  expect(result).toMatchObject({
    outcome: 'closed',
    launched: ['fix-cart'],
    proposals: [],
    askedMain: true,
  });
  const fixer = (await client.request('agent.list', { session: session.id })).agents.find(
    (agent) => agent.name === 'fix-cart',
  );
  expect(fixer).toMatchObject({ kind: 'implement' });
  await until(
    () =>
      mainRunner(harness).sent.some((message) => message.text.includes('yourself, one at a time')),
    'the fix in main message',
  );
  expect(mainRunner(harness).sent.at(-1)!.text).toContain('2. [to_fix]: rename the constant');
});

test('a fix that cannot be launched becomes a proposal whose reason stays out of its task and mission', async () => {
  const { root, client, session } = await boot();
  await client.request('agent.create', {
    session: session.id,
    name: 'audit',
    task: 'Review the carts',
    kind: 'review',
    target: 'main',
    mode: 'cold',
    mission: 'Review the carts',
  });
  await client.request('agent.create', {
    session: session.id,
    name: 'busy',
    task: 'Keep working',
    kind: 'implement',
    mode: 'cold',
    mission: 'Keep working',
  });
  await agentDone(client, session.id, root, 'audit', '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', text: 'expiry never set', location: 'src/cart.ts:3' }],
  });
  const result = await client.request('findings.decide', {
    session: session.id,
    agent: 'audit',
    decisions: [{ n: 1, decision: 'spawned', agent: 'busy', kind: 'implement' }],
  });
  expect(result.launched).toEqual([]);
  expect(result.proposals).toHaveLength(1);
  const snapshot = await client.request('state.snapshot', {});
  const proposal = snapshot.workspaces
    .flatMap((item) => item.sessions)
    .flatMap((item) => item.proposals)
    .find((item) => item.id === result.proposals[0])!;
  expect(proposal.problem).toBeTruthy();
  const carried = JSON.stringify([proposal.request, proposal.fields]);
  expect(carried).not.toContain(proposal.problem!);
  expect(proposal.request.instruction).not.toContain('not started');
  expect(proposal.fields?.mission ?? '').not.toContain(proposal.problem!);
});

function driver(client: Client, session: string, root: string) {
  const options = async (agent: string) =>
    (await client.request('agent.report', { session, agent })).summary!.options;
  const pick = async (agent: string, type: string, extra: Record<string, unknown> = {}) => {
    const option = (await options(agent)).find((item) => item.type === type);
    expect(option, `${type} on ${agent}`).toBeDefined();
    return client.request('agent.next', { session, agent, option: option!, ...extra });
  };
  const launchSpawn = async (agent: string) => {
    const spawned = await pick(agent, 'spawn');
    const snapshot = await client.request('state.snapshot', {});
    const proposal = snapshot.workspaces
      .flatMap((workspace) => workspace.sessions)
      .flatMap((item) => item.proposals)
      .find((item) => item.id === spawned.proposal)!;
    return client.request('agent.create', {
      session,
      proposal: proposal.id,
      name: proposal.fields!.name,
    });
  };
  return {
    options,
    pick,
    launchSpawn,
    finish: (name: string, text: string, extra = {}) =>
      agentDone(client, session, root, name, text, extra),
  };
}

test('a findings loop runs through agent.next and findings.decide, the spent round leading to its exhausted step', async () => {
  const { root, harness, client, session } = await boot();
  const { options, pick, launchSpawn, finish } = driver(client, session.id, root);
  const created = await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [{ kind: 'review', via: 'spawn', loop: { rounds: 1, exhausted: 'none' } }],
  });
  await until(() => harness.runners.some((runner) => runner.opts.agent), 'the implement agent');
  await finish('ttl', IMPLEMENTED);
  const launched = await launchSpawn('ttl');
  const review = launched.agent.name;
  const reviewerId = launched.agent.id;
  await until(() => harness.runners.length >= 3, 'the review agent');

  await finish(review, '## Verdict\n\nOne gap.\n', {
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
  expect((await options(review))[0]).toMatchObject({ type: 'triage', recommended: true });
  expect(await pick(review, 'triage')).toMatchObject({ open: 'triage' });
  const sent = await client.request('findings.decide', {
    session: session.id,
    agent: review,
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(sent).toMatchObject({ outcome: 'looping', round: { used: 1, rounds: 1 } });

  await finish('ttl', IMPLEMENTED);
  const held = await options('ttl');
  expect(held[0]).toMatchObject({
    type: 'back',
    target: review,
    label: `Back to ${review} (round 1 of 1)`,
  });
  await pick('ttl', 'back', { text: 'look at the expiry first' });
  const reviewer = () =>
    harness.runners.findLast((runner) => runner.opts.agent?.id === reviewerId)!;
  await expect
    .poll(() => reviewer().sent.at(-1)?.text)
    .toMatch(/what changed since your findings[\s\S]*look at the expiry first$/);

  await finish(review, '## Verdict\n\nFixed.\n');
  const spent = await options(review);
  expect(spent[0]).toMatchObject({ type: 'close', recommended: true });
  expect(spent.map((item) => item.type)).not.toContain('send-back');
  await pick(review, 'close');
  const run = (await client.request('agent.report', { session: session.id, agent: 'ttl' })).summary!
    .step!.run;
  expect(created.step!.run.id).toBe(run.id);
  expect(run.status).toBe('done');
});

test('a looper whose target closed offers the loop back on itself', async () => {
  const { root, harness, client, session } = await boot();
  const { options, pick, launchSpawn, finish } = driver(client, session.id, root);
  await client.request('agent.create', {
    session: session.id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
  });
  await until(() => harness.runners.some((runner) => runner.opts.agent), 'the implement agent');
  await finish('ttl', IMPLEMENTED);
  const { name: check, id: checkId } = (await launchSpawn('ttl')).agent;
  await until(() => harness.runners.length >= 3, 'the verify agent');
  await finish(check, CHECKED);
  await pick(check, 'send-back', { text: 'set the expiry' });
  await client.request('agent.close', { session: session.id, agent: 'ttl' });
  const resumed = await options(check);
  expect(resumed[0]).toMatchObject({
    type: 'back',
    target: check,
    label: `Back to ${check} (round 1 of 2)`,
  });
  await pick(check, 'back', { text: 'finish without it' });
  const checker = () => harness.runners.findLast((runner) => runner.opts.agent?.id === checkId)!;
  await expect.poll(() => checker().sent.at(-1)?.text).toContain('finish without it');
});

test('a session that does not run agents names them for its main, with no proposal', async () => {
  const { root, harness, client } = await boot();
  const session = randomUUID();
  const store = openCarnetStore({ env: { RUCHER_HOME: root, HOME: root } });
  try {
    const carnet = store.workspace('shop');
    carnet.sessions.ensure(session, join(root, 'repos', 'shop-api'));
    carnet.agents.start(session, { name: 'audit', task: 'Review', kind: 'review', target: 'main' });
    carnet.findings.replace(session, 'audit', [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
    ]);
    carnet.agents.update(session, 'audit', { status: 'review' });
  } finally {
    store.close();
  }
  const result = await client.request('findings.decide', {
    session,
    agent: 'audit',
    decisions: [
      { n: 1, decision: 'spawned', agent: 'fix-cart', kind: 'implement' },
      { n: 2, decision: 'fixed' },
    ],
  });
  expect(result).toMatchObject({
    outcome: 'closed',
    launched: [],
    proposals: [],
    planned: [{ name: 'fix-cart', kind: 'implement', n: [1] }],
    askedMain: false,
  });
  const snapshot = await client.request('state.snapshot', {});
  const proposals = snapshot.workspaces
    .flatMap((item) => item.sessions)
    .flatMap((item) => item.proposals);
  expect(proposals).toEqual([]);
  const { agents } = await client.request('agent.list', { session });
  expect(agents.map((agent) => agent.name)).not.toContain('fix-cart');
  expect(harness.runners.filter((runner) => runner.opts.agent)).toEqual([]);
});
