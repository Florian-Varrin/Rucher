import { afterEach, expect, test, vi } from 'vite-plus/test';
import { handedCommitText, openCarnetStore } from '@rucher/core';
import type { EventPayload, MethodParams } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';
import { LONG } from '../../system/tests/patience.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot() {
  const host = await bootHost();
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'gui' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
  });
  const id = session.id;
  const received: EventPayload<'line.received'>['lines'] = [];
  const messages: EventPayload<'chat.message'>[] = [];
  const queued: EventPayload<'chat.queued'>[] = [];
  const jobs: EventPayload<'job.changed'>['line'][] = [];
  client.on('job.changed', (event) => jobs.push(event.line));
  client.on('line.received', (event) => received.push(...event.lines));
  client.on('chat.message', (event) => messages.push(event));
  client.on('chat.queued', (event) => queued.push(event));
  await client.request('state.subscribe', {});

  const main = () => host.harness.runners.findLast((runner) => !runner.opts.agent)!;
  const say = (text: string, name?: string, extra: Partial<MethodParams<'chat.send'>> = {}) =>
    client.request('chat.send', {
      session: id,
      target: name ? { to: 'agent', name } : { to: 'main' },
      text,
      ...extra,
    });
  const call = (tool: string, args: Record<string, unknown>) =>
    `call ${tool} ${JSON.stringify(args)}`;
  const runnerOf = (name: string) =>
    host.harness.runners.findLast((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    );
  const launch = async (name: string, kind = 'research', mission = `Work on ${name}`) => {
    await client.request('agent.create', {
      session: id,
      name,
      task: `Work on ${name}`,
      kind,
      mode: 'cold',
      mission,
    });
    await expect.poll(() => runnerOf(name)?.sent.length ?? 0).toBeGreaterThan(0);
  };
  const handIn = async (name: string, extra: Record<string, unknown> = {}) => {
    const done = new Promise<void>((resolve) => {
      const off = client.on('agent.done', (payload) => {
        if (payload.agent !== name) return;
        off();
        resolve();
      });
    });
    const path = host.write(name, '## For the main\n\n- done\n');
    await say(call('agent_done', { name, report_path: path, ...extra }), name);
    await done;
  };
  const passOn = (name: string, text: string) => say(call('pass_to_session', { name, text }), name);
  // Each event of the agent once, as its job's line told it.
  const agentLines = (name: string) => [
    ...new Map(
      jobs.flatMap(({ job, events }) =>
        events
          .filter((event) => event.agent === name)
          .map((event) => [event.id, { messageId: event.id, job }] as const),
      ),
    ).values(),
  ];
  const history = async () => (await client.request('chat.history', { session: id })).messages;
  // What the session calls, and the text its tool answered.
  const tool = async (name: string, args: Record<string, unknown>) => {
    const count = messages.length;
    await say(call(name, args));
    const answer = () =>
      messages
        .slice(count)
        .find((message) => !('about' in message) && !message.agent && message.role === 'assistant');
    await expect.poll(answer).toBeDefined();
    return answer()!.text;
  };
  const turns = () =>
    host.harness.runners.filter((runner) => !runner.opts.agent).flatMap((runner) => runner.sent);
  return {
    host,
    client,
    jobs,
    id,
    main,
    say,
    call,
    launch,
    handIn,
    passOn,
    agentLines,
    history,
    tool,
    turns,
    received,
    messages,
    queued,
  };
}

test('a line is marked once the session has read it, with the text it read', async () => {
  const { client, id, say, main, launch, agentLines, received } = await boot();
  await say('hello');
  await launch('look');
  await expect.poll(() => agentLines('look').length).toBeGreaterThan(0);
  const [line] = agentLines('look');
  expect(line).toMatchObject({ job: expect.any(Number) });
  const entry = async () =>
    (await client.request('chat.history', { session: id })).jobs
      ?.flatMap((job) => job.events)
      .find((event) => event.id === line!.messageId);
  expect(await entry()).toMatchObject({ pending: true });
  expect((await entry())?.received).toBeUndefined();

  main().holding = true;
  await say('hi');
  expect(main().sent.at(-1)!.text).toContain('agent look launched');
  expect(received).toEqual([]);
  expect((await entry())?.received).toBeUndefined();

  await main().read('prompt');
  await expect.poll(() => received.length).toBe(1);
  const read = /<rucher-context>\n(.*)\n<\/rucher-context>/.exec(main().sent.at(-1)!.text)![1];
  expect(received[0]).toMatchObject({ id: line!.messageId, text: read });
  expect(await entry()).toMatchObject({ received: { text: read, at: received[0]!.at } });
});

test.each([true, false])(
  'a steered message carrying the state of a compaction marks each line once, delivery %s',
  async (delivery) => {
    const { say, main, launch, agentLines, received, host } = await boot();
    host.harness.capabilities.delivery = delivery;
    await say('hello');
    main().holding = true;
    await say('open');
    await main().read('prompt');
    main().report({ type: 'compacted', id: 'c1', trigger: 'auto' });
    await launch('look');
    await expect.poll(() => agentLines('look').length).toBeGreaterThan(0);
    await say('steered', undefined, { mode: 'steer' });
    expect(main().sent.at(-1)!.text).toContain('agent look launched');
    if (delivery) await main().read('mid-turn');
    await expect.poll(() => received.length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received.map((line) => line.id)).toEqual([agentLines('look')[0]!.messageId]);
  },
);

test('a gesture that left no line marks none of the agent', async () => {
  const { client, id, say, launch, handIn, agentLines, received } = await boot();
  await say('hello');
  await launch('look');
  await handIn('look');
  await say('first');
  await expect.poll(() => received.length).toBeGreaterThan(0);
  const marked = received.length;
  const lines = agentLines('look').length;
  await client.request('agent.inject', { session: id, agent: 'look', full: true });
  await say('second');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(agentLines('look')).toHaveLength(lines);
  expect(received).toHaveLength(marked);
});

test('two replies handed to the session wake it once, after the messages of the supervisor', async () => {
  const { client, id, say, main, launch, passOn, history, received, messages, queued } =
    await boot();
  await launch('api');
  await launch('web');
  await say('hello');
  main().holding = true;
  await say('wait');
  await passOn('api', 'Also drop the cron.');
  await passOn('web', 'Rename the route.');
  await expect.poll(() => queued.at(-1)?.text ?? '').toContain('Rename the route.');
  await say('mine');
  expect(new Set(queued.map((event) => event.messageId)).size).toBe(2);
  const label = 'Session woken up · api and web passed your message on';
  const wakeId = queued[0]!.messageId;
  expect(queued.find((event) => event.messageId === wakeId && event.label === label)).toBeDefined();
  const said = () => queued.findLast((event) => event.messageId === wakeId)!.notice;
  await expect.poll(() => said()?.text).toContain('reads it after the messages above.');
  expect(said()).toMatchObject({ title: 'From api and web' });
  expect(queued.find((event) => event.messageId !== wakeId)!.notice).toBeUndefined();
  expect(await client.request('chat.force', { session: id, messageId: wakeId })).toEqual({
    state: 'none',
  });
  const replies = async () =>
    (await history()).flatMap((message) => (message.reply ? [message.reply] : []));
  expect((await replies()).map((reply) => reply.state)).toContain('passed-on');

  await main().read('prompt');
  await expect.poll(() => main().sent.at(-1)!.text).toMatch(/\nmine$/);
  expect((await history()).some((message) => message.id === wakeId)).toBe(false);
  await main().read('prompt');
  await expect.poll(() => main().sent.at(-1)!.text).toContain('<rucher-wake from="api,web">');
  const wake = main()
    .sent.at(-1)!
    .text.replace(/^<rucher-context>[\s\S]*?<\/rucher-context>\s*/, '');
  expect(wake).toContain(
    'api relays, in its own words:\nAlso drop the cron.\n<supervisor-reply to="api">\ncall pass_to_session',
  );
  expect(received.find((line) => line.id === wakeId)).toBeUndefined();
  await main().read('prompt');
  await expect.poll(() => received.find((line) => line.id === wakeId)?.text).toBe(wake);
  expect(messages.find((message) => message.messageId === wakeId)).toMatchObject({
    kind: 'event',
    text: label,
  });
  expect(main().sent.filter((input) => input.text.includes('<rucher-wake'))).toHaveLength(1);
});

test('a held queue keeps the wake until the supervisor writes again', async () => {
  const { client, id, say, main, launch, passOn, queued } = await boot();
  await launch('api');
  await say('ask go');
  await client.request('chat.interrupt', { session: id, target: { to: 'main' } });
  const activity = async () =>
    (await client.request('state.snapshot', {})).runners.find((runner) => runner.agent === null)
      ?.activity;
  await vi.waitFor(async () => expect(await activity()).toBe('idle'), LONG);
  const before = main().sent.length;
  await passOn('api', 'Drop the cron.');
  await expect.poll(() => queued.length).toBe(1);
  expect(queued[0]!.notice?.text).toContain('or now if you send it.');
  expect(queued[0]!.timing).toMatchObject({ next: 'now' });
  expect(main().sent).toHaveLength(before);
  await say('go on');
  await expect.poll(() => main().sent.at(-1)!.text).toContain('<rucher-wake from="api">');
  expect(main().sent.at(-2)!.text).toMatch(/go on$/);
});

test('a wake reaches an idle session at once; a Later, an answer or an end never does', async () => {
  const { client, id, main, launch, handIn, passOn, turns, queued } = await boot();
  await launch('look', 'plan');
  await handIn('look', { questions: [{ text: 'Keep the cron?', recommendation: 'Yes' }] });
  await client.request('agent.later', { session: id, agent: 'look' });
  await client.request('questions.answer', {
    session: id,
    agent: 'look',
    answers: [{ n: 1, answer: 'Yes' }],
  });
  expect(turns()).toEqual([]);
  expect(queued).toEqual([]);
  await launch('api');
  await passOn('api', 'Drop the cron.');
  await expect.poll(() => main()?.sent.at(-1)?.text ?? '').toContain('Drop the cron.');
  const text = main().sent.at(-1)!.text;
  expect(text).toContain('put off by the human (gui)');
  expect(text).toContain('1 question answered by the human (gui) · 1. Yes');
});

test('a dismissed proposal and a message to an agent are told to the session', async () => {
  const { client, id, say, main, launch, tool } = await boot();
  await launch('look');
  await tool('launch_propose', { name: 'ttl', task: 'Plan the ttl', kind: 'research' });
  const { workspaces } = await client.request('state.snapshot', {});
  const [proposal] = workspaces[0]!.sessions[0]!.proposals;
  await client.request('launch.dismiss', { session: id, proposal: proposal!.id });
  await say(
    'Look at the cron too, and every job that runs with it, one after the other please.',
    'look',
  );
  await say('hi');
  const text = main().sent.at(-1)!.text;
  expect(text).toContain(`launch proposal ${proposal!.id} (ttl) dismissed by the human (gui)`);
  expect(text).toMatch(
    /messaged by the human \(gui\) · Look at the cron too, .* after the other [a-z]*…/,
  );
});

test("the session's own tools interrupt, compact, dismiss, keep documents and search", async () => {
  const { client, id, say, launch, tool, host } = await boot();
  await say('hello carts');
  await launch('look');
  expect(await tool('agent_compact', { name: 'look' })).toContain('look: compaction asked');
  expect(await tool('agent_interrupt', { name: 'look' })).toContain('look: paused');
  await tool('launch_propose', { name: 'ttl', task: 'Plan the ttl', kind: 'research' });
  expect(await tool('launch_dismiss', { proposal: 1 })).toContain('proposal 1 dismissed');
  const path = host.write('notes', '# Cart notes\n');
  expect(await tool('ref_add', { path })).toContain(path);
  expect((await client.request('ref.list', { session: id })).references).toHaveLength(1);
  expect(await tool('ref_remove', { ref: path })).toContain('Removed');
  expect((await client.request('ref.list', { session: id })).references).toHaveLength(0);
  expect(await tool('session_find', { question: 'zebra' })).toContain('nothing found');
  expect(await tool('session_find', { question: 'look' })).not.toContain('failed');
});

test('agent_interrupt without a name pauses the agents at work, and names them', async () => {
  const { say, launch, tool, host } = await boot();
  await say('hello carts');
  await launch('look');
  await launch('map');
  await launch('rest');
  const runnerOf = (name: string) =>
    host.harness.runners.find((runner) =>
      runner.sent[0]?.text.startsWith(`You are agent \`${name}\``),
    )!;
  await say('ask ls', 'look');
  await say('ask ls', 'map');
  runnerOf('look').holding = true;
  await say('then the tests', 'look');

  const answer = await tool('agent_interrupt', {});
  expect(answer).toContain('Paused: look, map, rest');
});

test('agent_interrupt pauses the forks that only start when the turn ends', async () => {
  const { say, call, messages, host } = await boot();
  await say('hello carts');
  const fork = { name: 'ttl', task: 't', kind: 'plan', fork: true };
  await say(
    [
      call('agent_create', fork),
      call('agent_interrupt', {}),
      call('agent_interrupt', { name: 'ttl' }),
    ].join('\n'),
  );
  const texts = () => messages.map((message) => ('text' in message ? message.text : ''));
  await expect
    .poll(texts)
    .toContainEqual(expect.stringContaining('Paused: ttl\nttl is not at work: nothing to pause'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(host.harness.runners).toHaveLength(1);
});

test('an agent the server runs says how much context it holds', async () => {
  const { client, id, launch, say, host } = await boot();
  await launch('look');
  const tokens = async () => {
    const [snapshot, list] = await Promise.all([
      client.request('state.snapshot', {}),
      client.request('agent.list', { session: id }),
    ]);
    return [snapshot.workspaces[0]!.sessions[0]!.agents[0], list.agents[0]].map(
      (agent) => agent?.contextTokens,
    );
  };
  expect(await tokens()).toEqual([null, null]);
  host.harness.runners.at(-1)!.gauge = {
    tokens: 84_000,
    autoCompact: true,
  };
  await say('go on', 'look');
  await expect.poll(tokens).toEqual([84_000, 84_000]);
});

test('an agent the supervisor never wrote to wakes nobody', async () => {
  const { say, call, launch, main, messages, queued } = await boot();
  await say('hello');
  const sent = main().sent.length;
  await launch(
    'api',
    'research',
    `\n${call('pass_to_session', { name: 'api', text: 'Push now.' })}`,
  );
  await expect
    .poll(() => messages.map((message) => ('text' in message ? message.text : '')).join('\n'))
    .toContain('The supervisor sent api no reply to pass on');
  expect(main().sent).toHaveLength(sent);
  expect(queued).toEqual([]);
});

test('a wake says its turn is next once the one ahead of it is read', async () => {
  const { host, client, id, say, launch, passOn, queued } = await boot();
  await launch('api');
  const asked = new Promise<string>((resolve) =>
    client.on('permission.requested', (event) => resolve(event.id)),
  );
  await say('ask go');
  const permission = await asked;
  const store = openCarnetStore({ env: { RUCHER_HOME: host.root, HOME: host.root } });
  const text = handedCommitText('lead', 'web', 'the hook refuses');
  store.forSession(id).queue.enqueue(id, { id: 'commit', kind: 'wake', text });
  store.close();
  await passOn('api', 'Drop the cron.');
  const said = () =>
    queued.flatMap(({ notice }) => (notice?.title === 'From api' ? [notice.text] : []));
  await expect.poll(said).toContainEqual(expect.stringContaining('after the messages above'));
  const before = said().length;
  await client.request('permission.resolve', { id: permission, decision: 'allow' });
  await expect
    .poll(() => said().slice(before))
    .toContainEqual(expect.stringContaining('when its turn ends'));
});

test('a pass-on that joins a wake left by a closed session sends it, after an unread message', async () => {
  const { client, id, say, main, launch, passOn } = await boot();
  await launch('api');
  await say('hello');
  main().holding = true;
  await say('wait');
  await passOn('api', 'Drop the cron.');
  await client.request('session.close', { session: id });
  await client.request('session.resume', { session: id });
  expect(main().sent).toEqual([]);
  await passOn('api', 'Rename the route.');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('Rename the route.');
  expect(main().sent).toHaveLength(2);
  expect(main().sent[0]!.text).toContain('wait');
  expect(main().sent[1]!.text).toContain('Drop the cron.');
});

test('what a hook hands over is marked once the model writes, never for a cut turn', async () => {
  const { client, id, say, main, launch, agentLines, received, host } = await boot();
  const activity = async () =>
    (await client.request('state.snapshot', {})).runners.find((runner) => runner.agent === null)
      ?.activity;
  await say('ask go');
  await launch('look');
  await expect.poll(() => agentLines('look').length).toBeGreaterThan(0);
  expect(host.channel.context(id, 'tool')).toContain('agent look launched');
  await client.request('chat.interrupt', { session: id, target: { to: 'main' } });
  await vi.waitFor(async () => expect(await activity()).toBe('idle'), LONG);
  await say('ask again');
  main().report({ type: 'delta', messageId: 'm1', text: 'ok' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(received).toEqual([]);

  await launch('web');
  await expect.poll(() => agentLines('web').length).toBeGreaterThan(0);
  expect(host.channel.context(id, 'tool')).toContain('agent web launched');
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(received).toEqual([]);
  main().report({ type: 'delta', messageId: 'm2', text: 'ok' });
  await expect
    .poll(() => received.map((line) => line.id))
    .toEqual([agentLines('web')[0]!.messageId]);
});

test('compacting an agent that no longer runs says so, with nothing saved', async () => {
  const { say, launch, handIn, tool } = await boot();
  await say('hello');
  await launch('look');
  await handIn('look');
  const answer = await tool('agent_compact', { name: 'look' });
  expect(answer).toContain('look is not running: nothing to compact');
  expect(answer).not.toContain('Saved');
});

test('resuming a blocked agent with a text is told to the session', async () => {
  const { client, id, say, main, launch, handIn } = await boot();
  await launch('stuck');
  await handIn('stuck', { blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' } });
  const { items } = await client.request('pending.list', { session: id });
  await client.request('pending.reply', {
    session: id,
    item: items.find((item) => item.type === 'blocked')!.id,
    text: 'Redis is back.',
  });
  await say('hi');
  expect(main().sent.at(-1)!.text).toContain('modified by the human (gui) · Redis is back.');
});

test('a pass-on quotes all the supervisor sent the agent since it handed in, and no more', async () => {
  const { client, id, say, main, launch, handIn, passOn, tool, history } = await boot();
  await say('hello');
  await launch('api', 'plan');
  await say('before the hand-in', 'api');
  await handIn('api', {
    questions: [
      { text: 'Which client?', recommendation: 'ioredis' },
      { text: 'Keep the cron?', recommendation: 'yes' },
    ],
  });
  const replies = async () =>
    (await history()).flatMap((message) => (message.reply ? [message.reply.sent] : []));
  const before = (await replies()).length;
  await client.request('questions.answer', {
    session: id,
    agent: 'api',
    answers: [
      { n: 1, answer: 'node-redis' },
      { n: 2, answer: 'drop it' },
    ],
  });
  await say('old words', 'api');
  await client.request('agent.modify', { session: id, agent: 'api', text: 'new words' });
  expect((await replies()).slice(before)).toEqual([
    'node-redis',
    'drop it',
    'old words',
    'new words',
  ]);
  await tool('agent_modify', { name: 'api', text: 'the session speaking' });
  expect((await replies()).slice(before)).toHaveLength(4);

  await passOn('api', 'Drop the cron.');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('<rucher-wake');
  const wake = main().sent.at(-1)!.text;
  const quoted = (words: string) => `<supervisor-reply to="api">\n${words}\n</supervisor-reply>`;
  expect(wake).toContain(`api had asked: Which client?\n${quoted('node-redis')}`);
  expect(wake).toContain(`api had asked: Keep the cron?\n${quoted('drop it')}`);
  expect(wake).toContain(quoted('old words'));
  expect(wake).toContain(quoted('new words'));
  expect(wake).not.toContain('before the hand-in');
  expect(wake).not.toContain('the session speaking');
});

test('a reply the agent read as it handed in can still be passed on', async () => {
  const { host, say, call, main, launch, messages } = await boot();
  await say('hello');
  await launch('api');
  const path = host.write('api', '## For the main\n\n- done\n');
  const done = call('agent_done', { name: 'api', report_path: path });
  const pass = call('pass_to_session', { name: 'api', text: 'Drop the cron.' });
  await say(`also drop the cron\n${done}\n${pass}`, 'api');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('<rucher-wake from="api">');
  expect(main().sent.at(-1)!.text).toContain('<supervisor-reply to="api">\nalso drop the cron');
  expect(
    messages.map((message) => ('text' in message ? message.text : '')).join('\n'),
  ).not.toContain('no reply to pass on');
});

test('a message to all and one in a thread leave a line, a pending.reply only its own', async () => {
  const { client, id, say, launch, handIn, history } = await boot();
  const replies = async () =>
    (await history()).flatMap((message) => (message.reply ? [message.reply.sent] : []));
  await say('hello');
  await launch('web');
  await client.request('chat.send', { session: id, target: { to: 'all' }, text: 'for everyone' });
  expect(await replies()).toEqual(['for everyone']);

  await launch('api', 'plan');
  await handIn('api', { questions: [{ text: 'Which client?', recommendation: 'ioredis' }] });
  const before = (await replies()).length;
  const { thread } = await client.request('discussion.open', {
    session: id,
    agent: 'api',
    item: 'question',
    n: 1,
  });
  await client.request('chat.send', {
    session: id,
    target: { to: 'thread', id: thread.id },
    text: 'why that one?',
  });
  expect(
    (await history())
      .flatMap((message) => (message.reply ? [message.reply] : []))
      .slice(before)
      .map((line) => [line.text, line.sent]),
  ).toEqual([
    ['Discuss → api · in its thread', null],
    ['why that one? → api · in its thread', 'why that one?'],
  ]);

  await launch('stuck');
  await handIn('stuck', { blocked: { on: 'environment', cause: 'redis is down', tried: 'ping' } });
  const count = (await replies()).length;
  const { items } = await client.request('pending.list', { session: id });
  await client.request('pending.reply', {
    session: id,
    item: items.find((item) => item.type === 'blocked')!.id,
    text: 'Redis is back.',
  });
  expect((await replies()).slice(count)).toEqual(['Redis is back.']);
});

test('a close by the session is never sent to it, and waits for nothing', async () => {
  const { say, launch, handIn, tool, jobs, received } = await boot();
  await say('hello');
  await launch('look');
  await handIn('look');
  await say('read it');
  await expect.poll(() => received.length).toBeGreaterThan(0);
  await tool('agent_drop', { name: 'look', reason: 'read' });
  await expect.poll(() => jobs.at(-1)!.events.at(-1)!.text).toBe('closed');
  const events = jobs.at(-1)!.events;
  expect(events.at(-1)).not.toHaveProperty('received');
  expect(events.at(-1)).not.toHaveProperty('pending');
  expect(events.findLast((event) => event.received || event.pending)?.received).toBeDefined();
});

test('a job has one line, told whole on each change', async () => {
  const { client, id, say, launch, handIn, jobs, history } = await boot();
  await say('hello');
  await launch('look');
  await expect.poll(() => jobs.length).toBeGreaterThan(0);
  const first = jobs[0]!;
  expect(first).toMatchObject({ id: `job-${first.job}`, text: 'look is researching' });
  await handIn('look');
  await expect.poll(() => jobs.at(-1)!.events.length).toBeGreaterThan(1);
  const last = jobs.at(-1)!;
  expect(last).toMatchObject({ id: first.id, at: first.at, title: first.title });
  expect(last.text).toBe('look finished the research');

  await client.request('agent.close', { session: id, agent: 'look' });
  await expect.poll(() => jobs.at(-1)!.events.at(-1)!.text).toBe('closed');
  expect(jobs.at(-1)!.text).toBe('look finished the research');

  const page = await client.request('chat.history', { session: id });
  expect(page.jobs).toMatchObject([{ id: first.id, events: jobs.at(-1)!.events.map((e) => e) }]);
  const placed = (await history()).filter(
    (entry) => entry.kind === 'job' && !entry.id.startsWith('act-'),
  );
  expect(placed).toMatchObject([{ id: first.id, at: first.at }]);
});

test('job_rename and agent_interrupt take a job by number or name', async () => {
  const { say, launch, tool, id, client } = await boot();
  await say('hello carts');
  await launch('look');
  await launch('map');
  expect(await tool('job_rename', { job: 'look', title: 'Carts' })).toContain('is now "Carts"');
  await say('ask ls', 'look');
  await say('ask ls', 'map');
  expect(await tool('agent_interrupt', { job: 'carts' })).toContain('Paused: look');
  expect(await tool('agent_interrupt', { name: 'map', job: 'carts' })).toContain('not both');
  expect(await tool('agent_interrupt', { job: 'nowhere' })).toContain('No open job named');
  // The main's own rename is not told back to it.
  await say('hi');
  const history = await client.request('chat.history', { session: id });
  expect(JSON.stringify(history.jobs)).toContain('Carts');
});

test('job.stop pauses the forks still to start and the agents with a queued message', async () => {
  const { client, id, say, launch, host } = await boot();
  await say('hello carts');
  await launch('look');
  await say('ask ls', 'look');
  const look = host.harness.runners.find((runner) =>
    runner.sent[0]?.text.startsWith('You are agent `look`'),
  )!;
  look.holding = true;
  await say('then the tests', 'look');
  await say('ask ls');
  await client.request('agent.create', {
    session: id,
    name: 'ttl',
    task: 't',
    kind: 'plan',
    mode: 'fork',
    job: 'Look',
  });
  const [view] = (await client.request('state.snapshot', {})).workspaces[0]!.sessions;
  expect(await client.request('job.stop', { session: id, job: view!.jobs[0]!.id })).toEqual({
    interrupted: ['look', 'ttl'],
    waiting: [],
    goesOn: [],
  });
});

test('Allow or Later alone is not a reply to pass on', async () => {
  const { client, id, say, call, main, launch, handIn } = await boot();
  await launch('api');
  const asked = new Promise<{ id: string }>((resolve) => {
    const off = client.on('permission.requested', (payload) => {
      off();
      resolve(payload);
    });
  });
  await say('ask pnpm test', 'api');
  await client.request('permission.resolve', { id: (await asked).id, decision: 'allow' });
  const allowed = (await client.request('chat.history', { session: id })).messages.find(
    (message) => message.kind === 'reply' && message.reply?.text.startsWith('Allow'),
  );
  expect(allowed?.kind === 'reply' ? allowed.reply : undefined).toMatchObject({
    sent: null,
    state: 'done',
  });
  await say(call('pass_to_session', { name: 'api', text: 'Push now.' }), 'api');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('<rucher-wake');
  expect(main().sent.at(-1)!.text).not.toContain('<supervisor-reply to="api">\nAllow');

  await launch('look', 'plan');
  await handIn('look', { questions: [{ text: 'Keep the cron?', recommendation: 'Yes' }] });
  await client.request('agent.later', { session: id, agent: 'look' });
  const later = (await client.request('chat.history', { session: id })).messages.find(
    (message) => message.kind === 'reply' && message.reply?.text.startsWith('Later'),
  );
  expect(later?.kind === 'reply' ? later.reply : undefined).toMatchObject({
    sent: null,
    state: 'done',
  });
  await say(call('pass_to_session', { name: 'look', text: 'Push now.' }), 'look');
  await expect.poll(() => main().sent.at(-1)?.text ?? '').toContain('<rucher-wake from="look">');
  expect(main().sent.at(-1)!.text).not.toContain('<supervisor-reply to="look">\nLater');
});
