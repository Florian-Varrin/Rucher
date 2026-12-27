import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import type { Client, EventName, EventPayload, NextType, PendingItem } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';

// A client that knows the protocol and nothing else: every name, choice, message and next step it
// uses comes from the server, or is what a human would type.

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function next<E extends EventName>(
  client: Client,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = client.on(event, (payload) => {
      if (!match(payload)) return;
      off();
      resolve(payload);
    });
  });
}

const PLAN = `## Understanding

Carts never expire.

## Plan

1. Add an expiry to carts.

## Decisions

1. Which client?
2. Which TTL?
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

// A connected client on its own session, and the gestures a human makes on it.
async function bare() {
  // The user's own: by default the session leading the job would answer first.
  const host = await bootHost(
    { autonomy: { gestures: { question: 'human', triage: 'human' } } },
    // No turn but the client's, however slow the computer.
    { wakeDelayMs: 600_000 },
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'bare' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;

  const briefed = new Set<string>();
  const told = new Set<string>();
  const attention: string[] = [];
  client.on('chat.message', (payload) => {
    if (payload.agent) briefed.add(payload.agent);
  });
  client.on('job.changed', ({ line }) => {
    for (const event of line.events) told.add(event.agent);
  });
  client.on('attention', (payload) => attention.push(payload.reason));
  await client.request('state.subscribe', {});

  const running = async (name: string) => {
    await expect.poll(() => briefed.has(name)).toBe(true);
  };
  // What the agent does is the harness's script: the client only types a message to it.
  const handIn = async (name: string, text: string, extra: Record<string, unknown> = {}) => {
    const done = next(client, 'agent.done', (payload) => payload.agent === name);
    const call = JSON.stringify({ name, report_path: host.write(name, text), ...extra });
    await client.request('chat.send', {
      session: id,
      target: { to: 'agent', name },
      text: `call agent_done ${call}`,
    });
    await done;
    // The server's log of the agent reaches the main's chat once the changes settle.
    await expect.poll(() => told.has(name)).toBe(true);
  };
  const options = async (agent: string) =>
    (await client.request('agent.report', { session: id, agent })).summary!.options;
  const pick = async (agent: string, type: NextType) => {
    const option = (await options(agent)).find((item) => item.type === type);
    expect(option, `${type} on ${agent}`).toBeDefined();
    return client.request('agent.next', { session: id, agent, option: option! });
  };
  const view = async (name: string) =>
    (await client.request('agent.list', { session: id })).agents.find(
      (agent) => agent.name === name,
    );
  const sessionView = async () =>
    (await client.request('state.snapshot', {})).workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((item) => item.id === id)!;
  const launchProposal = async (proposalId: number) => {
    const proposal = (await sessionView()).proposals.find((item) => item.id === proposalId)!;
    return client.request('agent.create', {
      session: id,
      proposal: proposal.id,
      name: proposal.fields!.name,
    });
  };

  return {
    host,
    client,
    id,
    briefed,
    attention,
    running,
    handIn,
    options,
    pick,
    view,
    sessionView,
    launchProposal,
  };
}

test('a bare client drives a session end to end', async () => {
  const { host, client, id, attention, running, handIn } = await bare();
  const list = async () => (await client.request('pending.list', { session: id })).items;
  // The first item of that title once the server lists it.
  const waiting = async (title: string, type?: string) => {
    const match = async () =>
      (await list()).find((item) => item.title === title && (!type || item.type === type));
    await expect.poll(match).toBeDefined();
    return (await match())!;
  };
  const reply = (item: string, extra: { option?: string; text?: string }) =>
    client.request('pending.reply', { session: id, item, ...extra });
  const choose = async (item: PendingItem, label: string) => {
    const option = item.options.find((entry) => entry.label === label);
    expect(
      option,
      `${label} on ${item.title}: ${item.options.map((o) => o.label).join(', ')}`,
    ).toBeDefined();
    return reply(item.id, { option: option!.id });
  };
  const changed: number[] = [];
  client.on('pending.changed', (payload) => changed.push(payload.items.length));

  // A launch with a chain the server suggests.
  const asked = { session: id, kind: 'implement', mode: 'cold' as const, task: 'Expire carts' };
  const first = await client.request('launch.suggest', { ...asked, mission: '' });
  expect(first.problems).toEqual([expect.stringMatching(/mission/i)]);
  const chain = first.chains.find(
    (item) => item.then.length === 1 && item.then[0]!.kind === 'review' && item.then[0]!.loop,
  )!;
  const suggestion = await client.request('launch.suggest', {
    ...asked,
    mission: 'Expire carts after a day',
    then: chain.then,
  });
  expect(suggestion.problems).toEqual([]);
  const launched = await client.request('agent.create', {
    session: id,
    name: suggestion.name!,
    task: asked.task,
    kind: asked.kind,
    mode: suggestion.mode,
    mission: 'Expire carts after a day',
    then: chain.then,
  });
  const implement = launched.agent.name;
  await running(implement);

  // A tool permission, worded by the server.
  const replied = next(client, 'chat.message', (payload) => payload.text === 'allowed');
  await client.request('chat.send', {
    session: id,
    target: { to: 'agent', name: implement },
    text: 'ask pnpm add ioredis',
  });
  const permission = await waiting(`${implement} asks for permission`, 'permission');
  expect(permission.text).toBe('runs `ask pnpm add ioredis`');
  expect((await choose(permission, 'Allow')).line).toMatchObject({ state: 'done' });
  await replied;

  // A question of the session.
  await client.request('chat.send', {
    session: id,
    target: { to: 'main' },
    text: `use AskUserQuestion ${JSON.stringify({
      questions: [{ question: 'Keep it?', header: 'Keep', options: [{ label: 'keep' }] }],
    })}`,
  });
  const prompt = await waiting('The session asks', 'session-question');
  await choose(prompt, 'keep');
  expect(host.harness.runners.flatMap((runner) => [...runner.answers.values()])).toContainEqual({
    '0': 'keep',
  });

  // A planning agent asks: one question is discussed in a thread, the other answered.
  const planned = await client.request('agent.create', {
    session: id,
    name: 'look',
    task: 'Plan the expiry',
    kind: 'plan',
    mode: 'cold',
    mission: 'Plan the expiry',
  });
  await running(planned.agent.name);
  await handIn('look', PLAN, {
    questions: [
      { text: 'Which client?', recommendation: 'ioredis', alternatives: ['node-redis'] },
      { text: 'Which TTL?', recommendation: '300 seconds' },
    ],
  });
  const client1 = await waiting('look asks', 'question');
  const discussed = await choose(client1, 'Discuss');
  expect(discussed.thread).toBeDefined();
  await reply(client1.id, {
    text: `call discussion_propose ${JSON.stringify({ name: 'look', item: 'question', n: 1, answer: 'ioredis' })}`,
  });
  await expect
    .poll(async () => (await list()).find((item) => item.id === client1.id)?.thread?.proposal)
    .toBe('ioredis');
  const settled = await choose(await waiting('look asks', 'question'), 'Accept');
  const ttl = (await list()).find((item) => item.id === settled.next)!;
  expect(ttl.text).toBe('Which TTL?');
  await choose(ttl, '300 seconds');

  // Later, after an agent still at work: the item waits for it, then comes back first.
  await choose(await waiting('look finished its plan'), `Later, after ${implement}`);
  expect((await list()).some((item) => item.agent === 'look')).toBe(false);
  await handIn(implement, IMPLEMENTED);
  await expect.poll(async () => (await list())[0]!.agent).toBe('look');
  await choose((await list())[0]!, 'Later');
  expect((await list()).at(-1)!.agent).toBe('look');
  await choose((await list()).at(-1)!, 'Close');

  // The chain's next step, then a triage: one finding goes back, one starts a fix agent.
  await choose(await waiting(`${implement} handed in its report`), 'Spawn review');
  await expect.poll(async () => (await list()).some((item) => item.type === 'proposal')).toBe(true);
  const proposal = (await list()).find((item) => item.type === 'proposal')!;
  await choose(proposal, 'Launch');
  const review = (await client.request('agent.list', { session: id })).agents.find(
    (agent) => agent.kind === 'review',
  )!.name;
  await running(review);
  await handIn(review, '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
    ],
  });
  const gap = await waiting(`${review} · finding 1 of 2`);
  const reworking = next(
    client,
    'chat.message',
    (payload) => payload.agent === implement && payload.text.includes('expiry never set'),
  );
  const held = await choose(gap, 'Send back');
  expect(held.line!.text).toBe(`Send back → ${implement} · goes with the others`);
  const nit = (await list()).find((item) => item.id === held.next)!;
  await choose(nit, 'Implement');
  await running('rename-constant');
  await reworking;

  // The loop: the target hands in again, the reviewer resumes, and nothing is left.
  await handIn(implement, IMPLEMENTED);
  const resumed = next(
    client,
    'agent.status',
    (payload) => payload.agent === review && payload.activity === 'working',
  );
  await choose(
    await waiting(`${implement} handed in its report`),
    `Back to ${review} (round 1 of 3)`,
  );
  await resumed;
  await handIn(review, '## Verdict\n\nFixed.\n');
  await choose(await waiting(`${review} handed in its report`), 'Close');
  const { summary } = await client.request('agent.report', { session: id, agent: implement });
  expect(summary!.step!.run.status).toBe('done');

  // The main's history tells what the agents did and what was replied, and the server said when
  // to look.
  const history = await client.request('chat.history', { session: id });
  const lines = history.jobs!.flatMap((job) => job.events);
  expect(lines.map((line) => line.agent)).toEqual(
    expect.arrayContaining([implement, 'look', review]),
  );
  const replies = history.messages.flatMap((message) => message.reply ?? []);
  expect(replies.map((line) => line.text)).toEqual(
    expect.arrayContaining([`Send back → ${implement}`, '300 seconds → look · all answered']),
  );
  expect(attention).toEqual(expect.arrayContaining(['permission', 'question', 'waiting']));
  expect(changed.length).toBeGreaterThan(0);
});

test('a bare client summarizes a report, and runs a loop on a report to its end', async () => {
  const { client, id, running, handIn, options, pick, view, launchProposal } = await bare();

  // One pick injects the report, closes the agent and asks the main to summarize.
  const research = await client.request('agent.create', {
    session: id,
    name: 'digest',
    task: 'How do carts expire',
    kind: 'research',
    mode: 'cold',
    mission: 'How do carts expire',
  });
  await running(research.agent.name);
  await handIn('digest', '## For the main\n\nThey never do.\n');
  const asked = next(
    client,
    'chat.message',
    (payload) => !payload.agent && payload.text.includes('Summarize what digest'),
  );
  expect((await pick('digest', 'summarize')).done).toMatch(/^digest injected/);
  await asked;
  expect(await view('digest')).toBeUndefined();

  // A loop on a report, not on findings.
  const launched = await client.request('agent.create', {
    session: id,
    name: 'ttl',
    task: 'Expire carts',
    kind: 'implement',
    mode: 'cold',
    mission: 'Expire carts after a day',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 1 } }],
  });
  await running('ttl');
  await handIn('ttl', IMPLEMENTED);
  const spawned = await pick('ttl', 'spawn');
  const check = (await launchProposal(spawned.proposal!)).agent.name;
  await running(check);
  await handIn(check, '## For the main\n\nThe expiry is never set.\n');
  const reworking = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'ttl' && payload.text.includes('The expiry is never set.'),
  );
  const sendBack = (await options(check)).find((option) => option.type === 'send-back')!;
  expect(sendBack).toMatchObject({ target: 'ttl', round: { used: 0, rounds: 1 } });
  await client.request('agent.next', { session: id, agent: check, option: sendBack });
  await reworking;
  await handIn('ttl', IMPLEMENTED);
  const resumed = next(
    client,
    'agent.status',
    (payload) => payload.agent === check && payload.activity === 'working',
  );
  await pick('ttl', 'back');
  await resumed;
  await handIn(check, '## For the main\n\nIt expires.\n');
  expect((await options(check)).map((option) => option.type)).not.toContain('send-back');
  await pick(check, 'close');
  const { summary } = await client.request('agent.report', { session: id, agent: 'ttl' });
  expect(summary!.step!.run.status).toBe('done');
  expect(launched.step!.run.id).toBe(summary!.step!.run.id);
});

test('a bare client applies, commits and unblocks through the list and the reply alone', async () => {
  const { host, client, id, running, handIn } = await bare();
  const list = async () => (await client.request('pending.list', { session: id })).items;
  const waiting = async (type: PendingItem['type']) => {
    // Git runs in between.
    await expect
      .poll(async () => (await list()).some((item) => item.type === type), { timeout: 15_000 })
      .toBe(true);
    return (await list()).find((item) => item.type === type)!;
  };
  const reply = (item: PendingItem, label: string) => {
    const option = item.options.find((entry) => entry.label === label)!;
    expect(
      option,
      `${label}: ${item.options.map((entry) => entry.label).join(', ')}`,
    ).toBeDefined();
    return client.request('pending.reply', { session: id, item: item.id, option: option.id });
  };
  const launch = async (name: string, kind: string) => {
    await client.request('agent.create', {
      session: id,
      name,
      task: 'Expire carts',
      kind,
      mode: 'cold',
      mission: 'Expire carts',
    });
    await running(name);
  };

  await launch('ttl', 'implement');
  const worktree = host.harness.runners.findLast((runner) => runner.opts.agent)!.opts.cwd;
  writeFileSync(join(worktree, 'cart.ts'), 'export {};\n');
  await handIn('ttl', IMPLEMENTED);

  // Apply and commit are the server's, with no turn of the session.
  const repo = join(host.root, 'repos', 'shop-api');
  execFileSync('git', ['config', 'user.name', 't'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: repo });
  const applied = await reply(await waiting('apply'), 'Apply');
  expect(applied.line).toMatchObject({ to: { type: 'server' }, state: 'done' });
  const commit = await waiting('commit');
  const committed = await reply(commit, 'Commit');
  expect(committed.line).toMatchObject({ text: expect.stringContaining('ttl: committed.') });
  expect(
    host.harness.runners.filter((runner) => !runner.opts.agent).flatMap((r) => r.sent),
  ).toEqual([]);

  await launch('stuck', 'research');
  await handIn('stuck', '', {
    blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' },
  });
  const blocked = await waiting('blocked');
  expect(blocked.text).toBe('redis is down');
  const resumed = next(
    client,
    'chat.message',
    (payload) => payload.agent === 'stuck' && payload.text.includes('redis is back'),
  );
  const sent = await client.request('pending.reply', {
    session: id,
    item: blocked.id,
    text: 'redis is back',
  });
  expect(sent.line).toMatchObject({ to: { type: 'agent', name: 'stuck' } });
  await resumed;
}, 45_000);

test('a bare client renames a session and a job, and stops the job, by what the server says', async () => {
  const { host, client, id, running, handIn, sessionView } = await bare();
  const launch = async (name: string) => {
    await client.request('agent.create', {
      session: id,
      name,
      task: 'Expire carts',
      kind: 'research',
      mode: 'cold',
      mission: 'Expire carts',
    });
    await running(name);
  };
  const say = (text: string, name?: string) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
    });
  const job = async (title: string) =>
    (await sessionView()).jobs.find((entry) => entry.title === title);
  await launch('ttl');
  await launch('other');

  // The session runs, and keeps running.
  expect((await sessionView()).can.rename).toBe(true);
  const renamed = await client.request('session.rename', { session: id, name: 'carts' });
  expect(renamed.session).toMatchObject({
    name: 'carts',
    title: 'carts [rucher]',
    holder: 'server',
  });
  await client.request('session.create', { workspace: 'shop', name: 'taken', kind: 'active' });
  await expect(client.request('session.rename', { session: id, name: 'taken' })).rejects.toThrow(
    'A session named "taken" already exists',
  );
  await expect(client.request('session.rename', { session: id, name: '  ' })).rejects.toThrow();

  // Neither is in a turn until it is given something that waits.
  await expect.poll(async () => (await job('Ttl'))!.can).toEqual({ rename: true, stop: false });
  await say('ask ls', 'ttl');
  await say('ask ls', 'other');
  await expect.poll(async () => (await job('Ttl'))!.can!.stop).toBe(true);
  await expect.poll(async () => (await job('Other'))!.can!.stop).toBe(true);

  const changed: string[] = [];
  client.on('job.changed', ({ line }) => changed.push(line.title ?? ''));
  const target = (await job('Ttl'))!;
  await expect(
    client.request('job.rename', { session: id, job: target.id, title: 'Other' }),
  ).rejects.toThrow('already named');
  await client.request('job.rename', { session: id, job: target.id, title: 'Cart expiry' });
  await expect.poll(() => changed).toContain('Cart expiry');
  await say('hi');
  await expect
    .poll(() => host.harness.runners.flatMap((runner) => runner.sent.map((input) => input.text)))
    .toContainEqual(
      expect.stringContaining(`job ${target.id} "Ttl" renamed "Cart expiry" by the human (bare)`),
    );

  const stopped = await client.request('job.stop', { session: id, job: target.id });
  expect(stopped).toEqual({ interrupted: ['ttl'], waiting: [], goesOn: [] });
  await expect.poll(async () => (await job('Cart expiry'))!.can!.stop).toBe(false);
  expect((await job('Cart expiry'))!.agents).toEqual(['ttl']);
  expect((await job('Other'))!.can!.stop).toBe(true);

  await handIn('ttl', '## For the main\n\nCarts never expire zebra.\n');
  const found = await client.request('find', { question: 'zebra', workspace: 'shop' });
  expect(found.sessions[0]!.hits).toContainEqual(expect.objectContaining({ agent: 'ttl' }));
});
