import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test } from 'vite-plus/test';
import { harnessDialect, registerHarness } from '@rucher/core';
import type { Client, EventName, EventPayload, MethodParams, StartOpts } from '@rucher/protocol';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// The server renders for its main harness from a dialect.
registerHarness({ ...harnessDialect(), id: 'grok-build' });

async function boot(asks = true) {
  const host = await bootHost(
    {},
    asks ? { main: { id: 'grok-build', asksThroughRucher: true } } : {},
  );
  cleanups.push(() => host.stop());
  const client = await connectOrSpawn({
    socketPath: host.socketPath,
    clientInfo: { name: 'test' },
  });
  cleanups.unshift(() => client.close());
  const { session } = await client.request('session.create', {
    workspace: 'shop',
    name: 'cart',
    kind: 'active',
    ...(asks ? { harness: 'grok-build' as const } : {}),
  });
  const pending = async () => (await client.request('pending.list', { session: session.id })).items;
  const reply = (item: string, extra: Partial<MethodParams<'pending.reply'>>) =>
    client.request('pending.reply', { session: session.id, item, ...extra });
  const ask = async (...questions: Record<string, unknown>[]) => {
    const asked = next(client, 'permission.requested');
    const answered = next(client, 'chat.message', ({ role }) => role === 'assistant');
    // The fake harness holds the send until its script ends.
    const sent = client.request('chat.send', {
      session: session.id,
      target: { to: 'main' },
      text: `call question_ask ${JSON.stringify({ questions })}`,
    });
    return { request: await asked, answered: answered.then(async (one) => (await sent, one)) };
  };
  const say = async (text: string) => {
    const replied = next(client, 'chat.message', ({ role }) => role === 'assistant');
    await client.request('chat.send', { session: session.id, target: { to: 'main' }, text });
    return (await replied).text;
  };
  const activity = async () => (await client.request('state.snapshot', {})).runners[0]!.activity;
  return { host, client, session, pending, reply, ask, say, activity };
}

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

async function toolNames({ mcp }: StartOpts): Promise<string[]> {
  const client = new McpClient({ name: 'lister', version: '0.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcp.url), {
      requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } },
    }),
  );
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((tool) => tool.name);
}

const redis = 'Which Redis client should the cache use?';
const options = [{ label: 'ioredis', description: 'Cluster aware' }, { label: 'node-redis' }];

test('a question with options waits as a session question and its answer goes back', async () => {
  const { client, pending, reply, ask } = await boot();
  const { request, answered } = await ask({ question: redis, header: 'Client', options });
  expect(request).toMatchObject({
    tool: 'question_ask',
    cause: 'question',
    question: { questions: [{ text: redis, header: 'Client', options, multiSelect: false }] },
  });
  const [item] = await pending();
  expect(item).toMatchObject({ type: 'session-question', text: redis });
  expect(item!.options.map(({ label }) => label)).toEqual(['ioredis', 'node-redis', 'Skip']);
  const { runners } = await client.request('state.snapshot', {});
  expect(runners[0]).toMatchObject({ activity: 'waiting' });
  await reply(item!.id, { option: 'label:1' });
  expect((await answered).text).toBe(`${redis}\n→ node-redis`);
  expect(await pending()).toEqual([]);
});

test('several questions take several choices and free text', async () => {
  const { client, ask } = await boot();
  const { request, answered } = await ask(
    {
      question: 'Which checks?',
      options: [{ label: 'lint' }, { label: 'types' }],
      multiSelect: true,
    },
    { question: 'What name?' },
  );
  await client.request('permission.resolve', {
    id: request.id,
    decision: 'allow',
    answers: { 0: ['lint', 'types'], 1: 'cart-cache' },
  });
  expect((await answered).text).toBe('Which checks?\n→ lint, types\nWhat name?\n→ cart-cache');
});

test('a question without options takes a text', async () => {
  const { pending, reply, ask } = await boot();
  const { answered } = await ask({ question: 'What name?' });
  const [item] = await pending();
  expect(item!.options.map(({ label }) => label)).toEqual(['Skip']);
  await reply(item!.id, { text: 'cart-cache' });
  expect((await answered).text).toBe('What name?\n→ cart-cache');
});

test('a skipped question says so to the session', async () => {
  const { pending, reply, ask } = await boot();
  const { answered } = await ask({ question: redis, options });
  const [item] = await pending();
  await reply(item!.id, { option: 'skip' });
  expect((await answered).text).toBe('The human skipped the question.');
});

test('an interrupt cancels the question', async () => {
  const { client, session, pending, ask } = await boot();
  const { request, answered } = await ask({ question: redis, options });
  const resolved = next(client, 'permission.resolved');
  await client.request('chat.interrupt', { session: session.id, target: { to: 'main' } });
  expect(await resolved).toMatchObject({ id: request.id, decision: 'deny' });
  expect((await answered).text).toBe('The question was cancelled before an answer.');
  expect(await pending()).toEqual([]);
  expect(await client.request('permission.resolve', { id: request.id, decision: 'allow' })).toEqual(
    { resolved: false },
  );
});

test('only a harness that asks through Rucher is offered the tool', async () => {
  const offered = async (asks: boolean) => {
    const { host, client, session } = await boot(asks);
    const up = next(client, 'chat.message', ({ role }) => role === 'assistant');
    await client.request('chat.send', { session: session.id, target: { to: 'main' }, text: 'hi' });
    await up;
    return toolNames(host.harness.runners[0]!.opts);
  };
  expect(await offered(true)).toContain('question_ask');
  expect(await offered(false)).not.toContain('question_ask');
});

test('the question is tied to its call, told before or after it is made', async () => {
  for (const toldLate of [false, true]) {
    const { host, client, pending, reply, say, ask } = await boot();
    await say('hi');
    host.harness.runners[0]!.toldLate = toldLate;
    const call = next(client, 'chat.tool', ({ status }) => status === 'started');
    const { request, answered } = await ask({ question: redis, options });
    expect(request.toolCallId).toBe((await call).id);
    await reply((await pending())[0]!.id, { option: 'label:0' });
    await answered;
  }
});

test('a question its call gave up on stays, and its late answer goes as a message', async () => {
  const { host, client, pending, reply, say, ask, activity } = await boot();
  await say('hi');
  host.harness.runners[0]!.callTimeoutMs = 2_000;
  const { answered } = await ask({ question: redis, options });
  expect((await answered).text).toContain('question_ask failed');
  const [item] = await pending();
  expect(item).toMatchObject({ type: 'session-question', text: redis });
  expect(await activity()).toBe('idle');
  const sent = next(client, 'chat.message', ({ role }) => role === 'assistant');
  await reply(item!.id, { option: 'label:1' });
  expect((await sent).text).toContain(`${redis}\n→ node-redis`);
  expect(await pending()).toEqual([]);
});

test('a call that comes after its turn ended holds nothing', async () => {
  const { host, pending, say, activity } = await boot();
  await say('hi');
  const { mcp } = host.harness.runners[0]!.opts;
  const late = new McpClient({ name: 'late', version: '0.0.0' });
  await late.connect(
    new StreamableHTTPClientTransport(new URL(mcp.url), {
      requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } },
    }),
  );
  const result = await late.callTool({
    name: 'question_ask',
    arguments: { questions: [{ question: redis }] },
  });
  await late.close();
  expect(result.content).toEqual([
    { type: 'text', text: 'The question was cancelled before an answer.' },
  ]);
  expect(await pending()).toEqual([]);
  expect(await activity()).toBe('idle');
  expect(await say('next')).toBe('echo: next');
});
