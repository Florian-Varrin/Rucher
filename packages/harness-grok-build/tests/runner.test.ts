import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { type ConversationFiles, conversationFiles } from '@rucher/core';
import type { RunnerEvent } from '@rucher/protocol';
import { describe, expect, test } from 'vite-plus/test';
import { grokBuildHarness } from '../src/index.ts';
import { options, runners, setup, watch } from './host.ts';

const of = <T extends RunnerEvent['type']>(events: RunnerEvent[], type: T) =>
  events.filter((event) => event.type === type) as Extract<RunnerEvent, { type: T }>[];

const call = (callId: string, type: string, args: unknown, result?: unknown) => ({
  type: result === undefined ? 'tool-call-started' : 'tool-call-completed',
  callId,
  toolCall: { type, args, ...(result === undefined ? {} : { result }) },
});

const modelCall = (inputTokens: number) => ({
  type: 'model-call-completed',
  usage: { inputTokens, outputTokens: 10, cacheReadTokens: 100, cacheWriteTokens: 0 },
});

const ok = { status: 'success', value: {} };

// A main's messages wait for their own turn.
const { agent: _agent, ...mainOptions } = options;

function state(pid: number): string {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]![0]!;
  } catch {
    return 'gone';
  }
}

// The SDK shows each call to the hook before it runs, a shell's under an id of its own.
const hooked = (tool: string, id: string) => ({
  type: '$hook',
  payload: {
    hook_event_name: 'preToolUse',
    tool_name: tool,
    tool_use_id: id,
    tool_input: tool === 'Shell' ? { command: 'pnpm test', cwd: '' } : {},
    cwd: '',
  },
});

describe('a turn', () => {
  test('gives thoughts, text, tool calls, usage, context and history', async () => {
    const { harness, given, started, home } = setup({
      runs: [
        {
          steps: [
            { type: 'thinking-delta', text: 'Let me ' },
            { type: 'thinking-delta', text: 'see' },
            { type: 'thinking-completed', thinkingDurationMs: 12 },
            { type: 'text-delta', text: 'Reading' },
            call('a\nb', 'read', { path: '/repo/notes.txt' }),
            hooked('Read', 'a\nb'),
            call('a\nb', 'read', { path: '/repo/notes.txt' }, ok),
            call('c', 'shell', { command: 'pnpm test' }),
            hooked('Shell', 'other'),
            call(
              'c',
              'shell',
              { command: 'pnpm test' },
              { status: 'success', value: { exitCode: 1, stdout: 'nope' } },
            ),
            modelCall(1000),
            call('d', 'updateTodos', { todos: [] }),
            call('d', 'updateTodos', { todos: [] }, ok),
            call('e', 'mcp', {
              providerIdentifier: 'rucher',
              toolName: 'agent_update',
              args: { name: 'x', status: 'running' },
            }),
            hooked('MCP:agent_update', 'e'),
            call('e', 'mcp', {}, ok),
            modelCall(1500),
            { type: 'text-delta', text: 'Done.' },
            modelCall(2000),
          ],
        },
      ],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    const events = await until('turn-end');

    const ref = await runner.harnessRef;
    expect(ref).toBe(given('create').agentId);
    expect(of(events, 'run')[0]).toMatchObject({ model: 'grok-4.7', effort: 'high' });
    expect(of(events, 'delivered')).toEqual([{ type: 'delivered', id: 'm1' }]);
    expect(of(events, 'reasoning')[0]).toMatchObject({ text: 'Let me see', durationMs: 12 });
    expect(of(events, 'delta').map((event) => event.text)).toEqual(['Reading', 'Done.']);
    expect(of(events, 'message').map((event) => event.text)).toEqual(['Reading', 'Done.']);
    expect(of(events, 'progress').map((event) => event.doing)).toContain('thinking');
    expect(of(events, 'tool').map(({ id, line, status }) => [id, line, status])).toEqual([
      ['a_b', 'reads `/repo/notes.txt`', 'started'],
      ['a_b', 'reads `/repo/notes.txt`', 'done'],
      ['c', 'runs `pnpm test`', 'started'],
      ['c', 'runs `pnpm test`', 'failed'],
      ['d', 'uses updateTodos', 'started'],
      ['d', 'uses updateTodos', 'done'],
      ['e', 'uses mcp__rucher__agent_update', 'started'],
      ['e', 'uses mcp__rucher__agent_update', 'done'],
    ]);
    expect(of(events, 'usage')[0]).toEqual({
      type: 'usage',
      inputTokens: 4200,
      outputTokens: 30,
      cacheReadTokens: 300,
      firstContextTokens: 1000,
      lastContextTokens: 2000,
    });
    expect(of(events, 'context')[0]).toMatchObject({ tokens: 2000, window: 256_000 });
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'done' });

    // The variant sent is the chosen effort, never Fast nor the long context.
    const created = given('create');
    expect(created.model).toEqual({
      id: 'grok-4.7',
      params: [
        { id: 'context', value: '256k' },
        { id: 'reasoning_effort', value: 'high' },
        { id: 'fast', value: 'false' },
      ],
    });
    expect(created.disallowedTools).toEqual([
      'task',
      'askQuestion',
      'generateImage',
      'applyAgentDiff',
    ]);
    expect(created.mcpServers.rucher.headers).toEqual({ Authorization: 'Bearer token' });
    expect(created.local).toMatchObject({
      cwd: join(home, 'grok-build', 'start', 'session-1-7'),
      dirs: ['/run', '/repo'],
    });
    expect(created.env).toEqual({
      CURSOR_DATA_DIR: join(home, 'grok-build'),
      RUCHER_PROCESS_MARK: started[0]!.mark,
      RUCHER_SESSION_ID: 'session-1',
    });
    expect(started[0]!.pid).toBeGreaterThan(0);

    const { messages } = await harness.history(ref, home, { limit: 10 });
    expect(messages.map(({ role, text }) => [role, text])).toEqual([
      ['user', 'go'],
      ['assistant', 'Reading'],
      ['assistant', ''],
      ['assistant', 'Done.'],
    ]);
    expect(messages[1]).toMatchObject({ reasoning: 'Let me see', reasoningMs: 12 });
    expect(messages[1]!.tools!.map((tool) => tool.status)).toEqual(['done', 'failed']);
  });

  test('closes a refused call, which gets no end, once the model moves on', async () => {
    const { harness } = setup({
      runs: [
        {
          steps: [
            call('refused', 'shell', { command: 'git push -f' }),
            modelCall(100),
            { type: 'text-delta', text: 'Refused.' },
            call('last', 'edit', { path: '/repo/a' }),
          ],
        },
      ],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(of(events, 'tool').map(({ id, status }) => [id, status])).toEqual([
      ['refused', 'started'],
      ['refused', 'failed'],
      ['last', 'started'],
      ['last', 'failed'],
    ]);
  });

  test('takes a steered message, read where the model reads it', async () => {
    const { harness, given } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$steer' }] }],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    expect(await runner.steer!({ id: 'm2', text: 'also this' })).toBe('delivered');
    const events = await until('turn-end');
    expect(given('steer')).toBe('also this');
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
  });

  test('gives back a message Grok did not take, or with an image', async () => {
    const { harness } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$steer' }] }],
      steer: 'revert_to_followup',
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    expect(await runner.steer!({ text: 'nothing runs' })).toBe('requeue');
    await runner.send({ text: 'go' });
    await until('delta');
    const images = [{ mediaType: 'image/png', data: 'aa' }];
    expect(await runner.steer!({ text: 'see', images })).toBe('requeue');
    expect(await runner.steer!({ id: 'm2', text: 'late' })).toBe('requeue');
    const events = await until('turn-end');
    expect(of(events, 'delivered')).toEqual([]);
  });

  const working = { steps: [{ type: 'text-delta', text: 'one' }, { type: '$steer' }] };

  test('gives an agent its message in the turn at work', async () => {
    const { harness, calls, given } = setup({ runs: [working] });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'also this' });
    const events = await until('turn-end');
    expect(given('steer')).toBe('also this');
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
    expect(calls().filter((one) => one.call === 'send')).toHaveLength(1);
  });

  test('ends a turn only once a steer under way is answered', async () => {
    const { harness } = setup({ runs: [working], steer: 'late' });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'also this' });
    const events = await until('turn-end');
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
  });

  test('sends after the turn a message Grok handed back', async () => {
    const { harness, calls } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }, {}],
      steer: 'revert_to_followup',
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'also this' });
    while (!calls().some((one) => one.call === 'steer')) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await runner.interrupt();
    const events = await until('turn-end', 2);
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
    const sent = calls().filter((one) => one.call === 'send');
    expect(sent.map((one) => one.given.message)).toEqual(['go', 'also this']);
  });

  const image = [{ mediaType: 'image/png', data: 'aa' }];
  const delivered = (events: RunnerEvent[]) => of(events, 'delivered').map((event) => event.id);

  test.each([
    { name: 'a text', images: undefined },
    { name: 'an image', images: image },
  ])(
    'reads an unanswered steered message before $name sent after its turn is cut',
    async ({ images }) => {
      const { harness, calls } = setup({
        runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }, {}, {}],
        steer: 'never',
      });
      const runner = harness.start(options);
      const { until } = watch(runner);
      await runner.send({ id: 'm1', text: 'go' });
      await until('delta');
      await runner.send({ id: 'm2', text: 'first' });
      while (!calls().some((one) => one.call === 'steer')) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await runner.interrupt();
      await runner.send({ id: 'm3', text: 'then', ...(images ? { images } : {}) });
      const events = await until('turn-end', 3);
      expect(delivered(events)).toEqual(['m1', 'm2', 'm3']);
    },
  );

  test('keeps that order when the answer and the end of the turn are read at once', async () => {
    const { harness, calls } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }, {}, {}],
      steer: 'never',
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'first' });
    while (!calls().some((one) => one.call === 'steer')) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await runner.interrupt();
    await runner.send({ id: 'm3', text: 'then' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Nothing is read here while the worker answers the steer and ends the turn.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    const events = await until('turn-end', 3);
    expect(delivered(events)).toEqual(['m1', 'm2', 'm3']);
  });

  test('queues an image only once the steered text before it is read', async () => {
    const { harness } = setup({ runs: [working, {}], steer: 'late' });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'first' });
    await runner.send({ id: 'm3', text: 'then', images: image });
    const events = await until('turn-end', 2);
    expect(delivered(events)).toEqual(['m1', 'm2', 'm3']);
  });

  test('keeps a text behind an image sent into a taken up turn', async () => {
    const { harness, play } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }],
    });
    const first = harness.start(options);
    const before = watch(first);
    await first.send({ id: 'm0', text: 'go' });
    await before.until('delta');
    const ref = await first.harnessRef;
    await first.close();

    play({ resumeTurn: { steps: [{ type: 'text-delta', text: 'on' }, { type: '$sleep' }] } });
    const second = harness.resume(ref, options);
    const after = watch(second);
    await second.send({ id: 'm1', text: 'see', images: image });
    await after.until('delta');
    await second.send({ id: 'm2', text: 'then' });
    await after.until('delivered', 2);
    expect(delivered(after.events)).toEqual(['m1', 'm2']);
  });

  const unread = {
    runs: [
      { steps: [{ type: 'text-delta', text: 'one' }, { type: '$steer' }, { type: '$cancel' }] },
    ],
    steer: 'unread',
  };

  test('sends again a message its cut turn took and did not read', async () => {
    const { harness, calls } = setup({ ...unread, runs: [...unread.runs, {}] });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'also this' });
    while (!calls().some((one) => one.call === 'steer')) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await runner.interrupt();
    const events = await until('turn-end', 2);
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
    expect(calls().filter((one) => one.call === 'send')).toHaveLength(2);
  });

  test('leaves out of history a message a restart cut before it was read', async () => {
    const { harness, calls, home, play } = setup(unread);
    const first = harness.start(options);
    const before = watch(first);
    await first.send({ id: 'm1', text: 'go' });
    await before.until('delta');
    await first.send({ id: 'm2', text: 'also this' });
    while (!calls().some((one) => one.call === 'steer')) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const ref = await first.harnessRef;
    await first.close();
    expect(of(before.events, 'delivered').map((event) => event.id)).toEqual(['m1']);
    const ids = async () =>
      (await harness.history(ref, home, { limit: 10 })).messages.map((message) => message.id);
    expect(await ids()).not.toContain('m2');

    play({ resumeTurn: {} });
    const second = harness.resume(ref, options);
    const after = watch(second);
    await second.send({ id: 'm2', text: 'also this' });
    await after.until('turn-end');
    expect((await ids()).filter((id) => id === 'm2')).toHaveLength(1);
  });

  test('is interrupted by a cancel', async () => {
    const { harness, calls } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    await until('delta');
    await runner.interrupt();
    const events = await until('turn-end');
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'interrupted' });
    expect(calls().map((one) => one.call)).toContain('cancel');
  });

  test('interrupted leaves the queued message to run, and it ends as done', async () => {
    const { harness, calls } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'one' }, { type: '$cancel' }] }, {}],
    });
    const runner = harness.start(mainOptions);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.send({ id: 'm2', text: 'then this' });
    await runner.interrupt();
    const events = await until('turn-end', 2);
    expect(of(events, 'turn-end').map((event) => event.reason)).toEqual(['interrupted', 'done']);
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
    expect(calls().filter((one) => one.call === 'send')).toHaveLength(2);
  });

  test('reads a queued message that could not be sent, then fails its turn', async () => {
    const { harness } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'a' }, { type: '$steer' }] }],
    });
    const runner = harness.start(mainOptions);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    await until('delta');
    await runner.setEffort!('max');
    await runner.send({ id: 'm2', text: 'harder' });
    await runner.steer!({ text: 'end' });
    const events = await until('turn-end', 2);
    expect(of(events, 'delivered').map((event) => event.id)).toContain('m2');
    expect(of(events, 'error')[0]!.message).toMatch(/does not offer/);
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'failed' });
  });

  test('keeps a message interrupted while opening, ahead of the next one', async () => {
    const { harness, calls, given } = setup({});
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'brief', text: 'the brief' });
    await runner.interrupt();
    const events = await until('turn-end');
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'interrupted' });
    expect(of(events, 'delivered')).toEqual([]);
    expect(calls().map((one) => one.call)).not.toContain('send');
    await runner.send({ id: 'm2', text: 'go on' });
    await until('turn-end', 2);
    expect(given('send').message).toBe('the brief\n\ngo on');
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['brief', 'm2']);
  });

  test.each([
    { name: 'refused', sendError: 'the message is too long', next: 'again' },
    {
      name: 'failed for a passing cause',
      sendError: 'usage limit reached',
      next: 'go\n\nmore\n\nagain',
    },
  ])(
    'reports an interrupted message once the one after it is $name',
    async ({ sendError, next }) => {
      const { harness, calls, home } = setup({ sendError });
      const runner = harness.start(options);
      const { until } = watch(runner);
      await runner.send({ id: 'm1', text: 'go' });
      await runner.interrupt();
      await until('turn-end');
      await runner.send({ id: 'm2', text: 'more' });
      const events = await until('turn-end', 2);
      expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2']);
      const page = await harness.history(await runner.harnessRef, home, { limit: 10 });
      const texts = page.messages.map((message) => message.text);
      expect(texts.filter((text) => text === 'go' || text === 'more')).toEqual(['go', 'more']);
      await runner.send({ id: 'm3', text: 'again' });
      await until('turn-end', 3);
      const sent = calls().filter((one) => one.call === 'send');
      expect(sent.at(-1)!.given.message).toBe(next);
    },
  );

  test('sends again, with the next one, what a failed send never gave Grok', async () => {
    const { harness, calls } = setup({ sendError: 'usage limit reached' });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'brief', text: 'the brief' });
    await until('turn-end');
    await runner.send({ id: 'm2', text: 'go on' });
    const events = await until('turn-end', 2);
    const sent = calls().filter((one) => one.call === 'send');
    expect(sent.at(-1)!.given.message).toBe('the brief\n\ngo on');
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['brief', 'm2']);
  });

  test('drops a message Grok refuses, rather than send it with every later one', async () => {
    const { harness, calls } = setup({
      sendError: 'the message is too long',
      sendErrorStays: true,
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ id: 'm1', text: 'too big' });
    await until('turn-end');
    await runner.send({ id: 'm2', text: 'short' });
    await until('turn-end', 2);
    await runner.send({ id: 'm3', text: 'short again' });
    const events = await until('turn-end', 3);
    const sent = calls().filter((one) => one.call === 'send');
    expect(sent.map((one) => one.given.message)).toEqual(['too big', 'short', 'short again']);
    expect(of(events, 'delivered').map((event) => event.id)).toEqual(['m1', 'm2', 'm3']);
    expect(of(events, 'message')[0]).toMatchObject({
      synthetic: true,
      text: expect.stringContaining('was not sent'),
    });
    expect(of(events, 'turn-end')[0]).toEqual({
      type: 'turn-end',
      reason: 'failed',
      refused: true,
    });
  });

  test('keeps that message through a close', async () => {
    const { harness, given } = setup({});
    const runner = harness.start(options);
    const watched = watch(runner);
    await runner.send({ text: 'the brief' });
    await runner.interrupt();
    await watched.until('turn-end');
    const ref = await runner.harnessRef;
    await runner.close();
    const resumed = harness.resume(ref, options);
    const after = watch(resumed);
    await resumed.send({ text: 'go on' });
    await after.until('turn-end');
    expect(given('send').message).toBe('the brief\n\ngo on');
  });

  test('has a store folder of its own', async () => {
    const { harness, calls } = setup({});
    for (const runner of [harness.start(options), harness.start(options)]) {
      const { until } = watch(runner);
      await runner.send({ text: 'go' });
      await until('turn-end');
    }
    const created = calls().filter((one) => one.call === 'create');
    const stores = created.map((one) => one.given.local.store.root);
    expect(new Set(stores).size).toBe(2);
    expect(stores[0]).toContain(created[0]!.given.agentId);
  });

  test.runIf(process.platform === 'linux')(
    'ends what it started when closing its agent hangs',
    { timeout: 20_000 },
    async () => {
      const { harness, given } = setup({ hang: true });
      const runner = harness.start(options);
      const { until } = watch(runner);
      await runner.send({ text: 'go' });
      await until('turn-end');
      const command = given('background') as number;
      await runner.close();
      expect(['gone', 'Z']).toContain(state(command));
    },
  );

  test.runIf(process.platform === 'linux')(
    'ends the command of a turn it is closed in, not one a finished turn left',
    { timeout: 20_000 },
    async () => {
      const { harness, calls } = setup({ background: true, runs: [{}] });
      const left = harness.start(options);
      const first = watch(left);
      await left.send({ text: 'go' });
      await first.until('turn-end');
      await left.close();

      const next = setup({ background: true, runs: [{ steps: [{ type: '$cancel' }] }] });
      const cut = next.harness.start(options);
      watch(cut);
      await cut.send({ text: 'go' });
      while (!next.given('background')) await new Promise((resolve) => setTimeout(resolve, 20));
      await cut.close();

      const kept = calls().find((one) => one.call === 'background')!.given as number;
      expect(['gone', 'Z']).toContain(state(next.given('background') as number));
      expect(['gone', 'Z']).not.toContain(state(kept));
      process.kill(kept);
    },
  );

  test.runIf(process.platform === 'linux')(
    'keeps what runs when told to, in mid-turn too',
    { timeout: 20_000 },
    async () => {
      const { harness, given } = setup({
        background: true,
        runs: [{ steps: [{ type: '$cancel' }] }],
      });
      const runner = harness.start(options);
      watch(runner);
      await runner.send({ text: 'go' });
      while (!given('background')) await new Promise((resolve) => setTimeout(resolve, 20));
      await runner.close({ keepProcesses: true });
      const command = given('background') as number;
      expect(['gone', 'Z']).not.toContain(state(command));
      process.kill(command);
    },
  );

  test('sends images and a new effort', async () => {
    const { harness, given } = setup({});
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.setEffort!('low');
    await runner.send({ text: 'look', images: [{ mediaType: 'image/png', data: 'aa' }] });
    await until('turn-end');
    const { message, model } = given('send');
    expect(message).toEqual({
      text: '[Image #1]\nlook',
      images: [{ data: 'aa', mimeType: 'image/png' }],
    });
    expect(model.params).toContainEqual({ id: 'reasoning_effort', value: 'low' });
    expect(harness.lastImage!(await runner.harnessRef, '/run')).toBe(1);
  });

  test('offers a read-only agent the edit tool, not the delete tool', async () => {
    const { harness, given } = setup({});
    const runner = harness.start({ ...options, access: 'read-only', permissionMode: 'auto' });
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    await until('turn-end');
    expect(given('create').disallowedTools.at(-1)).toBe('delete');
    expect(given('create').disallowedTools).not.toContain('edit');
    expect(given('create').tools).toContain('edit');
    expect(given('create').tools).not.toContain('delete');
    expect(given('create').local.autoReview).toBe(true);
    expect(() => harness.start({ ...options, permissionMode: 'plan' })).toThrow(/permission mode/);
  });
});

describe('compaction', () => {
  test('asked for, then told as done', async () => {
    const { harness } = setup({ runs: [{ steps: [modelCall(9000)] }] });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    await until('turn-end');
    await runner.compact!();
    const events = await until('turn-end', 2);
    expect(of(events, 'compacting')).toEqual([
      { type: 'compacting', active: true },
      { type: 'compacting', active: false },
    ]);
    expect(of(events, 'compacted')[0]).toMatchObject({ trigger: 'manual', preTokens: 9000 });
    // What was read before it is no longer the context.
    expect(of(events, 'context')).toHaveLength(1);
    expect(await runner.readUsage!()).not.toHaveProperty('context');
    const ref = await runner.harnessRef;
    const { messages } = await harness.history(ref, '/run', { limit: 10 });
    expect(messages.at(-1)).toMatchObject({ kind: 'event', text: 'Compacted (manual): 9k tokens' });
  });

  test('asked for in mid-turn shows once it runs', async () => {
    const { harness } = setup({
      runs: [{ steps: [{ type: 'text-delta', text: 'a' }, { type: '$steer' }] }],
    });
    const runner = harness.start(options);
    const { events, until } = watch(runner);
    await runner.send({ text: 'go' });
    await until('delta');
    await runner.compact!();
    expect(of(events, 'compacting')).toEqual([]);
    await runner.steer!({ text: 'end' });
    await until('turn-end', 2);
    const types = events.map((event) => event.type);
    expect(types.indexOf('compacting')).toBeGreaterThan(types.indexOf('turn-end'));
    expect(of(events, 'compacting').map((event) => event.active)).toEqual([true, false]);
  });

  test('that fails says so', async () => {
    const { harness } = setup({ summary: 'error' });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.compact!();
    const events = await until('turn-end');
    expect(of(events, 'compacting')[1]).toMatchObject({ active: false, error: expect.any(String) });
    expect(of(events, 'compacted')).toEqual([]);
  });

  test('that Grok does alone shows the same', async () => {
    const { harness } = setup({
      runs: [{ steps: [{ type: 'summary-started' }, { type: 'summary-completed' }] }],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(of(events, 'compacted')[0]).toMatchObject({ trigger: 'auto' });
  });
});

describe('a cut turn', () => {
  const cut = {
    runs: [
      {
        steps: [
          { type: 'text-delta', text: 'working' },
          call('s', 'shell', { command: 'sleep 6' }),
          { type: '$kill' },
        ],
      },
    ],
  };

  test('fails when its process is killed, and is taken up again on resume', async () => {
    const first = setup(cut);
    const runner = first.harness.start(options);
    const watched = watch(runner);
    await runner.send({ id: 'm1', text: 'go' });
    const events = await watched.until('turn-end');
    expect(of(events, 'tool').map((event) => event.status)).toEqual(['started', 'failed']);
    expect(of(events, 'error')[0]!.message).toMatch(/SIGKILL/);
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'failed' });
    await expect(runner.send({ text: 'again' })).rejects.toThrow(/stopped/);

    first.play({
      resumeTurn: { steps: [{ type: '$steer' }, { type: 'text-delta', text: 'all done' }] },
    });
    const resumed = first.harness.resume(await runner.harnessRef, options);
    const after = watch(resumed);
    await resumed.send({ id: 'm2', text: 'go on' });
    const more = await after.until('turn-end');
    expect(first.calls().map((one) => one.call)).toContain('resumeTurn');
    // Every option is given again.
    expect(first.given('resume').options.mcpServers.rucher.url).toBe(options.mcp.url);
    expect(of(more, 'delivered')).toEqual([{ type: 'delivered', id: 'm2' }]);
    expect(of(more, 'message').map((event) => event.text)).toEqual(['all done']);
    expect(first.calls().filter((one) => one.call === 'send')).toHaveLength(1);
  });

  test.each([
    { name: 'the same runner', restarts: false },
    { name: 'a restart', restarts: true },
  ])(
    'sends a message once, after a cut turn and a failed send, across $name',
    async ({ restarts }) => {
      const first = setup(cut);
      let runner = first.harness.start(options);
      let watched = watch(runner);
      await runner.send({ text: 'the brief' });
      await watched.until('turn-end');
      const ref = await runner.harnessRef;
      first.play({ resumeTurnError: 'resume_nothing_saved', sendError: 'usage limit reached' });
      runner = first.harness.resume(ref, options);
      watched = watch(runner);
      await runner.send({ text: 'go on' });
      await watched.until('turn-end');
      if (restarts) {
        await runner.close();
        first.play({ resumeTurnError: 'resume_nothing_saved' });
        runner = first.harness.resume(ref, options);
        watched = watch(runner);
      }
      await runner.send({ text: 'again' });
      await watched.until('turn-end', restarts ? 1 : 2);
      const sent = first.calls().filter((one) => one.call === 'send');
      expect(sent.at(-1)!.given.message).toBe('the brief\n\ngo on\n\nagain');
    },
  );

  test.each([['nothing of it was saved', { resumeTurnError: 'resume_nothing_saved' }]])(
    'sends its prompt again when %s',
    async (_name, script) => {
      const first = setup(cut);
      const runner = first.harness.start(options);
      const watched = watch(runner);
      await runner.send({
        text: 'the brief',
        images: [{ mediaType: 'image/png', data: 'aa', number: 3 }],
      });
      await watched.until('turn-end');
      first.play(script);
      const resumed = first.harness.resume(await runner.harnessRef, options);
      const after = watch(resumed);
      await resumed.send({ text: 'go on' });
      await after.until('turn-end');
      const sent = first.calls().filter((one) => one.call === 'send');
      expect(sent.at(-1)!.given.message).toBe(
        'the brief\n(Not sent again, the images are lost: #3.)\n\ngo on',
      );
    },
  );

  test('steers again once the taken up turn moves', async () => {
    const first = setup(cut);
    const runner = first.harness.start(options);
    const watched = watch(runner);
    await runner.send({ text: 'go' });
    await watched.until('turn-end');
    first.play({
      steerLate: true,
      resumeTurn: { steps: [{ type: 'text-delta', text: 'on' }, { type: '$steer' }] },
    });
    const resumed = first.harness.resume(await runner.harnessRef, options);
    const after = watch(resumed);
    await resumed.send({ id: 'm2', text: 'not that' });
    const events = await after.until('turn-end');
    expect(of(events, 'delivered')).toEqual([{ type: 'delivered', id: 'm2' }]);
    expect(first.calls().filter((one) => one.call === 'steer')).toHaveLength(2);
    expect(first.calls().filter((one) => one.call === 'send')).toHaveLength(1);
  });

  test('does not send again a message steered into it, then stopped', async () => {
    const first = setup(cut);
    const runner = first.harness.start(options);
    const watched = watch(runner);
    await runner.send({ text: 'one' });
    await watched.until('turn-end');
    first.play({
      resumeTurn: { steps: [{ type: 'text-delta', text: 'on' }, { type: '$cancel' }] },
    });
    const resumed = first.harness.resume(await runner.harnessRef, options);
    const after = watch(resumed);
    await resumed.send({ id: 'm2', text: 'two' });
    await after.until('delivered');
    await resumed.interrupt();
    await after.until('turn-end');
    await resumed.send({ text: 'three' });
    await after.until('turn-end', 2);
    const given = first.calls().filter((one) => one.call === 'send' || one.call === 'steer');
    expect(given.map((one) => one.given.message ?? one.given)).toEqual(['one', 'two', 'three']);
  });

  test('left by a close is taken up too, but not an interrupted one', async () => {
    const script = { runs: [{ steps: [{ type: 'text-delta', text: 'a' }, { type: '$cancel' }] }] };
    const closed = setup(script);
    const runner = closed.harness.start(options);
    const watched = watch(runner);
    await runner.send({ text: 'go' });
    await watched.until('delta');
    await runner.close();
    expect(of(watched.events, 'turn-end')).toEqual([]);
    closed.play({ resumeTurn: {} });
    const resumed = closed.harness.resume(await runner.harnessRef, options);
    const after = watch(resumed);
    await resumed.send({ text: 'go on' });
    await after.until('turn-end');
    expect(closed.calls().map((one) => one.call)).toContain('resumeTurn');

    const stopped = setup(script);
    const other = stopped.harness.start(options);
    const events = watch(other);
    await other.send({ text: 'go' });
    await events.until('delta');
    await other.interrupt();
    await events.until('turn-end');
    stopped.play({ resumeTurn: {} });
    const next = stopped.harness.resume(await other.harnessRef, options);
    const then = watch(next);
    await next.send({ text: 'go on' });
    await then.until('turn-end');
    expect(stopped.calls().map((one) => one.call)).not.toContain('resumeTurn');
  });
});

test('gives the files of a conversation to purge', async () => {
  const { harness } = setup({});
  const runner = harness.start(options);
  const { until } = watch(runner);
  await runner.send({ text: 'go' });
  await until('turn-end');
  const id = await runner.harnessRef;
  const files = conversationFiles('grok-build')!.transcriptFiles(
    { id } as Parameters<ConversationFiles['transcriptFiles']>[0],
    {},
  );
  expect(files.map((file) => basename(file))).toContain(`${id}.jsonl`);
});

describe('the account', () => {
  test('is usable, and only its catalogue is read', async () => {
    const { harness, calls } = setup({});
    expect(await harness.account()).toEqual({ usable: true });
    expect(calls().map((one) => one.call)).toEqual(['status', 'list']);
    expect((await harness.models()).map((model) => model.id)).toContain('grok-4.7');
    expect(harness.capabilities.effort('grok-4.7')).toEqual(['low', 'high']);
  });

  test('is not connected', async () => {
    const { harness } = setup({ status: 'logged-out' });
    const account = await harness.account();
    expect(account).toMatchObject({ usable: false });
    expect(account).toHaveProperty('reason', expect.stringMatching(/set GROK_BUILD_API_KEY/));
    await expect(harness.models()).rejects.toThrow(/not connected/);
  });

  test('has a wrong environment key, which wins over the login', async () => {
    const { harness, calls } = setup({}, { CURSOR_API_KEY: 'wrong' });
    const account = await harness.account();
    expect(account).toHaveProperty(
      'reason',
      'Grok refused the key of CURSOR_API_KEY, which wins over any stored login: ' +
        'Invalid User API Key of <email>',
    );
    expect(calls().map((one) => one.call)).not.toContain('status');

    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(of(events, 'error')[0]!.message).toMatch(/CURSOR_API_KEY/);
    expect(of(events, 'error')[0]!.message).not.toMatch(/@/);
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'failed' });
    expect(calls().map((one) => one.call)).not.toContain('create');
  });

  test('is refused with a 401 in mid-turn', async () => {
    const { harness } = setup({
      runs: [
        {
          steps: [{ type: 'text-delta', text: 'a' }],
          status: 'error',
          error: { message: 'Unauthorized', code: 'unauthenticated' },
        },
      ],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(of(events, 'error')[0]!.message).toMatch(/login expired.*Unauthorized/);
    expect(events.at(-1)).toEqual({ type: 'turn-end', reason: 'failed' });
  });

  test('out of tokens says so before the turn fails', async () => {
    const { harness } = setup({
      runs: [{ status: 'error', error: { message: 'usage limit reached' } }],
    });
    const runner = harness.start(options);
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(events.slice(-3).map((event) => event.type)).toEqual([
      'out-of-tokens',
      'error',
      'turn-end',
    ]);
  });

  test('refuses a model or an effort before anything runs', async () => {
    const { harness, calls } = setup({});
    const runner = harness.start({ ...options, effort: 'max' });
    const { until } = watch(runner);
    await runner.send({ text: 'go' });
    const events = await until('turn-end');
    expect(of(events, 'error')[0]!.message).toBe('grok-4.7 does not offer the effort "max"');
    expect(calls().map((one) => one.call)).not.toContain('create');
  });

  test('that fails to open ends the runner with one failed turn', async () => {
    const { harness } = setup({}, { CURSOR_API_KEY: 'wrong' });
    const runner = harness.start(options);
    const events: RunnerEvent[] = [];
    await runner.send({ text: 'one' });
    await runner.send({ text: 'two' });
    // The stream ends by itself.
    for await (const event of runner.events()) events.push(event);
    expect(of(events, 'turn-end')).toEqual([{ type: 'turn-end', reason: 'failed' }]);
    await expect(runner.send({ text: 'three' })).rejects.toThrow(/stopped/);
    runners.push(runner);
  });

  test('is asked for once while the answer stands', async () => {
    const { harness, calls } = setup({});
    const answers = await Promise.all([harness.account(), harness.unusable!()]);
    expect(answers).toEqual([{ usable: true }, undefined]);
    await harness.account();
    expect(calls().filter((one) => one.call === 'list')).toHaveLength(1);
  });

  test('gives the reason it cannot run', async () => {
    const { harness } = setup({ status: 'logged-out' });
    expect(await harness.unusable!()).toMatch(/not connected/);
  });

  test('declares the SDK it runs, and the range it supports', () => {
    const { harness } = setup({});
    expect(harness.binary).toMatchObject({ name: '@cursor/sdk', minimum: '1.7.0', below: '2.0.0' });
    expect(harness.binary!.version).toMatch(/^1\./);
  });

  test('without the SDK is not installed', async () => {
    const harness = grokBuildHarness({
      env: {},
      directory: mkdtempSync(join(tmpdir(), 'grok-')),
      hooks: { preToolUse: () => undefined },
      sdk: '@cursor/not-installed',
    });
    expect(await harness.account()).toHaveProperty(
      'reason',
      expect.stringMatching(/not installed/),
    );
  });
});

test('a run left active by a process that is gone does not block the next message', async () => {
  const { harness } = setup({ staleRun: true, runs: [{}] });
  const runner = harness.resume('agent-never-used', options);
  const watched = watch(runner);
  await runner.send({ text: 'go' });
  await watched.until('turn-end');
  expect(watched.events.at(-1)).toEqual({ type: 'turn-end', reason: 'done' });
});
