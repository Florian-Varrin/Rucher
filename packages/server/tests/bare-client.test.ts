import { afterEach, expect, test } from 'vite-plus/test';
import type { Client, EventName, EventPayload, NextType } from '@rucher/protocol';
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
  const host = await bootHost();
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
    if (payload.kind === 'agent') told.add(payload.about!);
    else if (payload.agent) briefed.add(payload.agent);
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
  const {
    host,
    client,
    id,
    attention,
    running,
    handIn,
    options,
    pick,
    view,
    sessionView,
    launchProposal,
  } = await bare();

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
  const permission = next(client, 'permission.requested');
  const replied = next(client, 'chat.message', (payload) => payload.text === 'allowed');
  await client.request('chat.send', {
    session: id,
    target: { to: 'agent', name: implement },
    text: 'ask pnpm add ioredis',
  });
  const request = await permission;
  expect(request).toMatchObject({
    agent: implement,
    line: 'runs `ask pnpm add ioredis`',
    category: 'run',
  });
  expect(await client.request('permission.resolve', { id: request.id, decision: 'allow' })).toEqual(
    { resolved: true },
  );
  await replied;

  // A question of the main, answered by index.
  const question = next(client, 'permission.requested', (payload) => !!payload.question);
  await client.request('chat.send', {
    session: id,
    target: { to: 'main' },
    text: `use AskUserQuestion ${JSON.stringify({
      questions: [{ question: 'Keep it?', header: 'Keep', options: [{ label: 'keep' }] }],
    })}`,
  });
  const prompt = await question;
  const [shown] = prompt.question!.questions;
  expect(shown).toMatchObject({ text: 'Keep it?', header: 'Keep', multiSelect: false });
  await client.request('permission.resolve', {
    id: prompt.id,
    decision: 'allow',
    answers: { '0': shown!.options[0]!.label },
  });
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
  expect((await options('look'))[0]).toMatchObject({ type: 'answer', recommended: true });
  expect(await pick('look', 'answer')).toMatchObject({ open: 'questions' });
  const { thread } = await client.request('discussion.open', {
    session: id,
    agent: 'look',
    item: 'question',
    n: 1,
  });
  await client.request('chat.send', {
    session: id,
    target: { to: 'thread', id: thread.id },
    text: `call discussion_propose ${JSON.stringify({ name: 'look', item: 'question', n: 1, answer: 'ioredis' })}`,
  });
  await expect
    .poll(async () => (await client.request('discussion.list', { session: id })).threads[0])
    .toMatchObject({ proposal: { answer: 'ioredis' } });
  await client.request('discussion.settle', { session: id, thread: thread.id, settle: 'accept' });
  const { questions } = await client.request('questions.list', { session: id, agent: 'look' });
  expect(questions.map((item) => item.n)).toEqual([2]);
  const recommended = questions[0]!.options.find((option) => option.recommended)!;
  expect(
    await client.request('questions.answer', {
      session: id,
      agent: 'look',
      answers: [{ n: 2, answer: recommended.answer! }],
    }),
  ).toMatchObject({ open: 0 });

  // Later, after an agent still at work: the item waits for it, then comes back first.
  const after = (await options('look')).find(
    (item) => item.type === 'later-after' && item.after === implement,
  )!;
  await client.request('agent.next', { session: id, agent: 'look', option: after });
  expect(await view('look')).toMatchObject({ later: 'after', blockedOn: implement });
  await handIn(implement, IMPLEMENTED);
  expect(await view('look')).toMatchObject({ recalled: true });
  expect((await sessionView()).waiting[0]!.name).toBe('look');
  await pick('look', 'later');
  expect(await view('look')).toMatchObject({ later: 'plain' });
  expect((await sessionView()).waiting.at(-1)!.name).toBe('look');
  await pick('look', 'close');

  // The chain's next step, then a triage: one finding goes back, one starts a fix agent.
  const spawned = await pick(implement, 'spawn');
  expect(spawned).toMatchObject({ open: 'proposal' });
  const review = (await launchProposal(spawned.proposal!)).agent.name;
  await running(review);
  await handIn(review, '## Verdict\n\nTwo gaps.\n', {
    findings: [
      { severity: 'blocking', text: 'expiry never set' },
      { severity: 'to_fix', text: 'rename the constant' },
    ],
  });
  expect(await pick(review, 'triage')).toMatchObject({ open: 'triage' });
  const { findings } = await client.request('findings.list', { session: id, agent: review });
  const [gap, nit] = findings;
  const back = gap!.routeOptions.find((option) => option.decision === 'sent')!;
  const fix = nit!.routeOptions.find((option) => option.decision === 'spawned')!;
  const reworking = next(
    client,
    'chat.message',
    (payload) => payload.agent === implement && payload.text.includes('expiry never set'),
  );
  const decided = await client.request('findings.decide', {
    session: id,
    agent: review,
    decisions: [
      { n: gap!.n, decision: back.decision },
      { n: nit!.n, decision: fix.decision, kind: fix.kind, agent: 'ttl-name' },
    ],
  });
  expect(decided).toMatchObject({ outcome: 'looping', sent: [gap!.n] });
  expect(decided).toMatchObject({ launched: ['ttl-name'], proposals: [] });
  await running('ttl-name');
  await reworking;

  // The loop: the target hands in again, the reviewer resumes, and nothing is left.
  await handIn(implement, IMPLEMENTED);
  const resumed = next(
    client,
    'agent.status',
    (payload) => payload.agent === review && payload.activity === 'working',
  );
  await pick(implement, 'back');
  await resumed;
  await handIn(review, '## Verdict\n\nFixed.\n');
  await pick(review, 'close');
  const { summary } = await client.request('agent.report', { session: id, agent: implement });
  expect(summary!.step!.run.status).toBe('done');

  // The main's history tells what the agents did, and the server said when to look.
  const history = await client.request('chat.history', { session: id });
  const lines = history.messages.filter((message) => message.kind === 'agent');
  expect(lines.map((line) => line.about)).toEqual(
    expect.arrayContaining([implement, 'look', review]),
  );
  expect(attention).toEqual(expect.arrayContaining(['permission', 'question', 'waiting']));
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
