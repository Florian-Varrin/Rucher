import { Client as McpClient, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, expect, test } from 'vite-plus/test';
import { harnessDialect, registerHarness } from '@rucher/core';
import { connectOrSpawn } from '@rucher/protocol/node';
import { bootHost } from './bare-host.ts';
import { fakeHarness } from './fake-harness.ts';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

registerHarness({ ...harnessDialect(), id: 'grok-build' });

// No fork, no image into a running turn, no suggestion, no hook for the session's state.
function otherHarness() {
  const other = fakeHarness();
  return Object.assign(other, {
    id: 'grok-build' as const,
    givesSessionState: false,
    capabilities: {
      ...other.capabilities,
      fork: false,
      steer: 'text' as const,
      images: true,
      promptSuggestions: false,
      effort: () => ['low' as const],
    },
    models: () => Promise.resolve([{ id: 'grok-4.7', default: true }]),
    history: (ref: string) =>
      Promise.resolve({
        messages: [{ id: 'g1', role: 'user' as const, text: `grok ${ref}`, context: [] }],
        start: 0,
        total: 1,
      }),
  });
}

async function boot(run?: object) {
  const other = otherHarness();
  const host = await bootHost(
    { waves: { launch: 'auto' }, ...(run ? { run } : {}) },
    { otherHarnesses: () => [other] },
  );
  cleanups.push(() => host.stop());
  const connect = async () => {
    const connected = await connectOrSpawn({
      socketPath: host.socketPath,
      clientInfo: { name: 'test' },
    });
    cleanups.unshift(() => connected.close());
    return connected;
  };
  const client = await connect();
  const create = (extra: object = {}) =>
    client.request('session.create', {
      workspace: 'shop',
      name: 'cart',
      kind: 'active',
      harness: 'grok-build',
      ...extra,
    });
  return { host, client, connect, other, main: host.harness, create };
}

test('a session is created on the harness chosen and stays on it', async () => {
  const s = await boot();
  const { session } = await s.create({ model: 'grok-4.7', effort: 'low' });
  expect(session).toMatchObject({ harness: 'grok-build', model: 'grok-4.7', effort: 'low' });
  await s.client.request('chat.send', {
    target: { to: 'main' },
    session: session.id,
    text: 'hello',
  });
  expect(s.other.runners).toHaveLength(1);
  expect(s.main.runners).toHaveLength(0);
  expect((await s.client.request('server.status', {})).harnesses).toHaveLength(2);

  s.client.close();
  await s.host.restart();
  const again = await s.connect();
  const resumed = await again.request('session.resume', { session: session.id });
  expect(resumed.session.harness).toBe('grok-build');
  expect(s.other.runners[1]!.resumed).toBe(s.other.runners[0]!.id);
  const page = await again.request('chat.history', { session: session.id });
  expect(page.messages.map((message) => message.text)).toEqual([`grok ${s.other.runners[0]!.id}`]);
  expect(s.main.runners).toHaveLength(0);
});

test('the config places a session, and a refused choice is not replaced', async () => {
  const s = await boot({ default: { harness: 'grok-build' } });
  await expect(s.create({ harness: undefined, effort: 'max' })).rejects.toThrow(
    'grok-4.7 does not take effort max',
  );
  const { session } = await s.create({ harness: undefined });
  expect(session.harness).toBe('grok-build');
});

test('the choices of a new session are what its creation would take', async () => {
  const s = await boot({ default: { harness: 'grok-build' } });
  const choices = await s.client.request('session.choices', { workspace: 'shop' });
  expect(choices).toMatchObject({
    harness: 'grok-build',
    model: null,
    effort: null,
    models: [{ id: 'grok-4.7', default: true }],
    efforts: ['low'],
    harnesses: [{ id: 'claude-code' }, { id: 'grok-build' }],
  });
  const said = await s.client.request('session.choices', {
    workspace: 'shop',
    harness: 'claude-code',
  });
  expect(said.harness).toBe('claude-code');
  const carried = await s.client.request('session.choices', {
    workspace: 'shop',
    model: 'sonnet',
    effort: 'max',
  });
  expect(carried.unheld).toEqual(['model', 'effort']);

  Object.assign(s.other, { unusable: () => Promise.resolve('no account is connected') });
  const refused = await s.client.request('session.choices', { workspace: 'shop' });
  expect(refused.harnesses).toContainEqual({
    id: 'grok-build',
    unavailable: 'no account is connected',
  });
});

test('a compaction focus is refused on a harness that takes none', async () => {
  const s = await boot();
  Object.assign(s.other.capabilities, { compactFocus: false });
  const { session } = await s.create();
  await expect(
    s.client.request('chat.compact', {
      session: session.id,
      target: { to: 'main' },
      focus: 'the cart',
    }),
  ).rejects.toThrow('takes no compaction focus');
  await s.client.request('chat.compact', { session: session.id, target: { to: 'main' } });
});

test('what the harness cannot do is refused or kept for the next turn', async () => {
  const s = await boot();
  const { session } = await s.create();
  expect(session.can).toMatchObject({ detach: false });
  expect(session.can.detachBlocked).toContain('cannot be resumed in a terminal');
  await expect(
    s.client.request('session.detach', { session: session.id, confirmed: true }),
  ).rejects.toThrow('cannot be resumed in a terminal');

  s.other.holdMains = true;
  await s.client.request('chat.send', {
    target: { to: 'main' },
    session: session.id,
    text: 'open',
  });
  const runner = s.other.runners[0]!;
  const image = { mediaType: 'image/png' as const, data: 'aGk=' };
  const sent = await s.client.request('chat.send', {
    target: { to: 'main' },
    session: session.id,
    text: 'look',
    images: [image],
    mode: 'steer',
  });
  expect(sent.state).toBe('queued');
  expect(runner.sent.map((input) => input.text)).not.toContain('look');
  const text = await s.client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'and this',
    mode: 'steer',
  });
  expect(text.state).toBe('forced');
});

test('the state of a compacted session goes once with its next message', async () => {
  const s = await boot();
  const { session } = await s.create();
  await s.client.request('ref.add', {
    session: session.id,
    path: s.host.write('cart-rules', '# Cart rules'),
  });
  await s.client.request('chat.send', {
    target: { to: 'main' },
    session: session.id,
    text: 'one',
  });
  const runner = s.other.runners[0]!;
  await expect
    .poll(async () => {
      await s.client.request('chat.compact', { session: session.id, target: { to: 'main' } });
      return runner.compactions;
    })
    .toBeGreaterThan(0);
  runner.report({ type: 'compacted', id: 'c1', trigger: 'auto' });
  await new Promise((resolve) => setTimeout(resolve, 100));
  await s.client.request('chat.send', {
    target: { to: 'main' },
    session: session.id,
    text: 'two',
  });
  await expect.poll(() => runner.sent.at(-1)!.text).toContain('cart-rules');
  expect(runner.sent.at(-1)!.text).toMatch(/^<rucher-context>[\s\S]*two$/);
  await expect
    .poll(async () => {
      await s.client.request('chat.send', {
        target: { to: 'main' },
        session: session.id,
        text: 'three',
      });
      return runner.sent.at(-1)!.text;
    })
    .toBe('three');
});

test('a job of a session that cannot fork is led cold, from its brief', async () => {
  const s = await boot();
  const { session } = await s.create();
  const step = (id: string) => ({
    id,
    title: id,
    kind: 'research',
    brief: { goal: 'g', why: 'w', done: 'd' },
  });
  const job = { title: 'two looks', steps: [step('s1'), step('s2')], words: 'look twice' };
  await s.client.request('chat.send', {
    session: session.id,
    target: { to: 'main' },
    text: 'open',
  });
  const { url, token } = s.other.runners[0]!.opts.mcp;
  const mcp = new McpClient({ name: 'test', version: '0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  cleanups.unshift(() => mcp.close());
  const say = (args: Record<string, unknown>) =>
    mcp.callTool({ name: 'job_start', arguments: args });
  expect(JSON.stringify(await say(job))).toContain('pass a brief');
  expect(s.other.runners.filter((runner) => runner.opts.agent)).toHaveLength(0);
  await say({ ...job, brief: 'Compare the two carts' });
  await expect
    .poll(() =>
      s.other.runners.some((runner) =>
        runner.sent.some((input) => input.text.includes('Compare the two carts')),
      ),
    )
    .toBe(true);
  const { agents } = await s.client.request('agent.list', { session: session.id });
  expect(agents.find((agent) => agent.name === 'lead-1')).toMatchObject({
    harness: 'grok-build',
    context: 'cold',
  });

  await s.client.request('chat.interrupt', {
    session: session.id,
    target: { to: 'agent', name: 'lead-1' },
  });
  await s.client.request('pending.reply', {
    session: session.id,
    item: 'lead:1',
    option: 'lead:new',
  });
  await expect
    .poll(() =>
      s.other.runners.some((runner) =>
        runner.sent.some(
          (input) => input.text.includes('`lead-1-2`') && input.text.includes('two carts'),
        ),
      ),
    )
    .toBe(true);
  expect(s.main.runners).toHaveLength(0);
});

test('past compactAt, the server compacts a main between turns, and on request during one', async () => {
  const s = await boot();
  Object.assign(s.other, { serverCompacts: true });
  const { session } = await s.create();
  const send = (text: string) =>
    s.client.request('chat.send', { target: { to: 'main' }, session: session.id, text });
  await send('one');
  const runner = s.other.runners[0]!;
  await expect.poll(() => runner.sent.length).toBe(1);
  expect(runner.compactions).toBe(0);

  runner.gauge = { tokens: 400_000, compactAt: 150_000, autoCompact: true };
  await send('two');
  await expect.poll(() => runner.compactions).toBe(1);
  // The compaction's own turn, which reads the same full context, asked for no other.
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(runner.compactions).toBe(1);
  runner.gauge = undefined;

  runner.holding = true;
  await send('three');
  await s.client.request('chat.compact', { session: session.id, target: { to: 'main' } });
  expect(runner.compactions).toBe(1);
  runner.holding = false;
  await runner.read('prompt');
  await expect.poll(() => runner.compactions).toBe(2);
});

test('a resumed session is given its state ahead of its first message, once', async () => {
  const s = await boot();
  const { session } = await s.create();
  await s.client.request('ref.add', {
    session: session.id,
    path: s.host.write('cart-rules', '# Cart rules'),
  });
  const send = (client: typeof s.client, text: string) =>
    client.request('chat.send', { target: { to: 'main' }, session: session.id, text });
  await send(s.client, 'one');
  await expect.poll(() => s.other.runners[0]!.sent.length).toBe(1);
  expect(s.other.runners[0]!.sent[0]!.text).toContain('cart-rules');

  s.client.close();
  await s.host.restart();
  const again = await s.connect();
  await again.request('session.resume', { session: session.id });
  const runner = s.other.runners[1]!;
  await send(again, 'two');
  await expect.poll(() => runner.sent.length).toBe(1);
  expect(runner.sent[0]!.text).toMatch(/^<rucher-context>[\s\S]*cart-rules[\s\S]*two$/);
  expect(runner.sent[0]!.text).toContain('Rucher session cart resumed');
  await send(again, 'three');
  await expect.poll(() => runner.sent.at(-1)!.text).toBe('three');
});

test('a failed compaction of the server neither fails the session nor holds its queue', async () => {
  const s = await boot();
  Object.assign(s.other, { serverCompacts: true });
  const { session } = await s.create();
  const send = (text: string) =>
    s.client.request('chat.send', { target: { to: 'main' }, session: session.id, text });
  await send('one');
  const runner = s.other.runners[0]!;
  await expect.poll(() => runner.sent.length).toBe(1);
  runner.gauge = { tokens: 400_000, compactAt: 150_000, autoCompact: true };
  runner.compactHeld = true;
  await send('two');
  await expect.poll(() => runner.compactions).toBe(1);
  await send('three');
  runner.gauge = undefined;
  await runner.compactFails('no summary');
  await expect.poll(() => runner.sent.map((input) => input.text)).toContain('three');

  // The next turn past the threshold is compacted again.
  runner.gauge = { tokens: 400_000, compactAt: 150_000, autoCompact: true };
  await send('four');
  await expect.poll(() => runner.compactions).toBe(2);
});
