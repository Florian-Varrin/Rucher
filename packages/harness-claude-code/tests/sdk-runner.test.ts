import { expect, test, vi } from 'vite-plus/test';
import type { RunnerEvent } from '@rucher/protocol';
import { AsyncQueue } from '@rucher/core';
import { historyEntry } from '../src/sdk/history.ts';

let stream = new AsyncQueue<unknown>();
let prompted: AsyncIterable<unknown> | undefined;
let contextUsage: unknown;
let supported: () => Promise<unknown[]> = () => Promise.resolve([]);
const cancellable = new Set<string>();
let catalogue: () => Promise<unknown[]> = () => Promise.resolve([]);
const queries: { options: Record<string, unknown> }[] = [];

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: { options: Record<string, unknown>; prompt?: AsyncIterable<unknown> }) => {
    queries.push(args);
    prompted = args.prompt;
    return {
      [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
      interrupt: () => {
        stream.push({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['aborted'],
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
        });
        return Promise.resolve();
      },
      close: () => stream.close(),
      cancelAsyncMessage: (id: string) => Promise.resolve(cancellable.has(id)),
      getContextUsage: () => Promise.resolve(contextUsage),
      supportedCommands: () => supported(),
      supportedModels: () => catalogue(),
    };
  },
  getSessionMessages: () => Promise.resolve([]),
}));

const { claudeCodeHarness } = await import('../src/sdk/index.ts');
const { ModelCatalogue } = await import('../src/sdk/models.ts');

const hooks = {
  preToolUse: () => undefined,
  postToolUse: () => undefined,
  sessionStart: () => undefined,
  stop: () => undefined,
};

test('an interrupt ends the turn as interrupted, not failed', async () => {
  const harness = claudeCodeHarness({ path: '/opt/claude', env: {}, writeFence: false, hooks });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  await runner.interrupt();
  const ends: RunnerEvent[] = [];
  for await (const event of runner.events()) {
    if (event.type === 'error') ends.push(event);
    if (event.type !== 'turn-end') continue;
    ends.push(event);
    break;
  }
  expect(ends).toEqual([{ type: 'turn-end', reason: 'interrupted' }]);
  await runner.close();
});

test('a fork resumes its parent as a new conversation, cut at forkAt when given', () => {
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const opts = {
    cwd: '/run',
    dirs: [],
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'read-only' as const,
    roots: ['/run'],
    permissionMode: 'default',
    agent: { session: 's1', id: 3 },
  };
  harness.fork!('s1', opts);
  expect(queries.at(-1)?.options).toMatchObject({ resume: 's1', forkSession: true });
  expect(queries.at(-1)?.options).not.toHaveProperty('resumeSessionAt');
  expect(queries.at(-1)?.options).not.toHaveProperty('sessionId');
  harness.fork!('s1', { ...opts, forkAt: 'msg-uuid' });
  expect(queries.at(-1)?.options).toMatchObject({
    resume: 's1',
    forkSession: true,
    resumeSessionAt: 'msg-uuid',
  });
});

test("a read mid-turn gives the context and the turn's tokens so far, counted once per message", async () => {
  stream = new AsyncQueue<unknown>();
  contextUsage = { totalTokens: 30_000, rawMaxTokens: 400_000, isAutoCompactEnabled: false };
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  const events = runner.events()[Symbol.asyncIterator]();
  const assistant = (id: string, block: unknown, output: number) => ({
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: `u-${id}`,
    message: { id, content: [block], usage: { input_tokens: 100, output_tokens: output } },
  });
  stream.push(assistant('m1', { type: 'text', text: 'Looking' }, 5));
  stream.push(assistant('m1', { type: 'tool_use', id: 't1', name: 'Read', input: {} }, 20));
  stream.push(assistant('m2', { type: 'tool_use', id: 't2', name: 'Read', input: {} }, 10));
  for (let tools = 0; tools < 2;) {
    const { value } = await events.next();
    if ((value as RunnerEvent).type === 'tool') tools++;
  }
  expect(await runner.readUsage!()).toEqual({
    context: { tokens: 30_000, window: 400_000, autoCompact: false },
    turnTokens: 230,
  });
  stream.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    total_cost_usd: 0,
    usage: { input_tokens: 200, output_tokens: 30 },
  });
  for (;;) {
    const { value } = await events.next();
    if ((value as RunnerEvent).type === 'turn-end') break;
  }
  expect((await runner.readUsage!()).turnTokens).toBe(0);
  await runner.close();
});

test('the limit and the window stay out of the gauge until the model answers', async () => {
  stream = new AsyncQueue<unknown>();
  contextUsage = {
    totalTokens: 12_000,
    rawMaxTokens: 1_000_000,
    isAutoCompactEnabled: true,
    autoCompactThreshold: 967_000,
  };
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks,
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  expect(await runner.readUsage!()).toEqual({
    context: { tokens: 12_000, autoCompact: true },
    turnTokens: 0,
  });
  const events = runner.events()[Symbol.asyncIterator]();
  stream.push({
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u-m0',
    message: {
      id: 'm0',
      model: '<synthetic>',
      content: [{ type: 'text', text: 'Usage limit reached' }],
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
  for (;;) {
    const { value } = await events.next();
    if ((value as RunnerEvent).type === 'message') break;
  }
  expect((await runner.readUsage!())?.context).toEqual({ tokens: 12_000, autoCompact: true });
  stream.push({
    type: 'assistant',
    parent_tool_use_id: null,
    uuid: 'u-m1',
    message: {
      id: 'm1',
      content: [{ type: 'text', text: 'pong' }],
      usage: { input_tokens: 100, output_tokens: 5 },
    },
  });
  stream.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    total_cost_usd: 0,
    usage: { input_tokens: 100, output_tokens: 5 },
  });
  for (;;) {
    const { value } = await events.next();
    if ((value as RunnerEvent).type === 'turn-end') break;
  }
  contextUsage = {
    totalTokens: 12_200,
    rawMaxTokens: 400_000,
    isAutoCompactEnabled: true,
    autoCompactThreshold: 367_000,
  };
  expect(await runner.readUsage!()).toEqual({
    context: { tokens: 12_200, compactAt: 367_000, window: 400_000, autoCompact: true },
    turnTokens: 0,
  });
  await runner.close();
});

test('an ask is relayed with its cause and session grants, and a session allow keeps only the safe updates', async () => {
  stream = new AsyncQueue<unknown>();
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'auto',
  });
  const canUseTool = queries.at(-1)!.options.canUseTool as (
    tool: string,
    input: Record<string, unknown>,
    options: Record<string, unknown>,
  ) => Promise<unknown>;
  const events = runner.events()[Symbol.asyncIterator]();
  const next = async () => {
    for (;;) {
      const { value } = await events.next();
      if ((value as RunnerEvent).type === 'permission') return value as RunnerEvent;
    }
  };
  const suggestions = [
    {
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
      behavior: 'allow',
      destination: 'localSettings',
    },
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
  ];
  const signal = new AbortController().signal;
  const classifier = canUseTool(
    'Bash',
    { command: 'npm test' },
    { signal, suggestions, decisionReasonType: 'classifier' },
  );
  const asked = await next();
  expect(asked).toMatchObject({
    tool: 'Bash',
    cause: 'denials',
    sessionGrants: ['Bash(npm test:*)'],
  });
  runner.resolvePermission(
    asked.type === 'permission' ? asked.id : '',
    true,
    undefined,
    undefined,
    'session',
  );
  expect(await classifier).toEqual({
    behavior: 'allow',
    updatedPermissions: [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
        behavior: 'allow',
        destination: 'session',
      },
    ],
  });
  const once = canUseTool(
    'Bash',
    { command: 'rm x' },
    { signal, suggestions, suppressAlwaysAllowRule: true, matchedAskRule: 'Bash(rm:*)' },
  );
  const second = await next();
  expect(second).toMatchObject({ cause: 'rule' });
  expect(second).not.toHaveProperty('sessionGrants');
  runner.resolvePermission(
    second.type === 'permission' ? second.id : '',
    true,
    undefined,
    undefined,
    'session',
  );
  expect(await once).toEqual({ behavior: 'allow' });
  const asking = { questions: [{ question: 'Which?', header: 'H', options: [{ label: 'x' }] }] };
  const question = canUseTool('AskUserQuestion', asking, {
    signal,
    suggestions,
    toolUseID: 'toolu_1',
  });
  const questioned = await next();
  expect(questioned).toMatchObject({
    cause: 'question',
    toolCallId: 'toolu_1',
    question: {
      questions: [{ text: 'Which?', header: 'H', options: [{ label: 'x' }], multiSelect: false }],
    },
  });
  runner.resolvePermission(questioned.type === 'permission' ? questioned.id : '', true, undefined, {
    0: 'x',
  });
  expect(await question).toEqual({
    behavior: 'allow',
    updatedInput: { ...asking, answers: { 'Which?': 'x' } },
  });
  await runner.close();
});

test('the mode setting reaches the SDK and the init event reports the effective one', async () => {
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: true,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  expect(harness.capabilities.writeFence).toBe(true);
  expect(harness.capabilities.permissionModes).toContain('auto');
  expect(() =>
    harness.start({
      cwd: '/run',
      dirs: [],
      systemAppend: '',
      mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
      access: 'main',
      roots: ['/run'],
      permissionMode: 'bypassPermissions',
    }),
  ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
});

test('images alone are sent without an empty text block', async () => {
  stream = new AsyncQueue<unknown>();
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  const image = { mediaType: 'image/png', data: 'AA==' };
  const sent = prompted![Symbol.asyncIterator]();
  await runner.send({ text: '', images: [image] });
  const first = (await sent.next()).value as { message: { content: { type: string }[] } };
  expect(first.message.content.map((block) => block.type)).toEqual(['text', 'image']);
  await runner.send({ text: 'look', images: [image] });
  const second = (await sent.next()).value as { message: { content: { type: string }[] } };
  expect(second.message.content.map((block) => block.type)).toEqual(['text', 'image', 'text']);

  const other = { mediaType: 'image/png', data: 'BB==' };
  const sentAs = async (text: string, images: (typeof image & { number?: number })[]) => {
    await runner.send({ text, images });
    return ((await sent.next()).value as { message: { content: Block[] } }).message.content;
  };
  const read = (content: Block[]) =>
    historyEntry({ type: 'user', uuid: 'u1', message: { role: 'user', content } })!;
  const of = (content: Block[]) =>
    content.map((block) => (block.type === 'text' ? block.text : block.source!.data));

  // The whole text comes last, as typed: a command, a mention and a mark quoted in the context
  // included.
  const context = '<rucher-context>\nplan messaged · see [Image #1]\n</rucher-context>\n\n';
  for (const written of [
    'see [Image #1]\n\n  and [Image #2]  then\n\tthis',
    '[Image #1]/review @src/App.vue [Image #2] ultrathink',
    '/review [Image #1] now',
    '[Image #1]',
  ]) {
    const content = await sentAs(written, [image, other]);
    expect(of(content)).toEqual(['[Image #1]', 'AA==', '[Image #2]', 'BB==', written]);
    expect(read(content).text).toContain(written);
  }
  const written = 'look\n\n[Image #1] [Image #2]';
  const content = await sentAs(context + written, [image, other]);
  expect(of(content).at(-1)).toBe(context + written);
  expect(read(content)).toMatchObject({
    text: written,
    context: ['plan messaged · see [Image #1]'],
  });
  // An image no mark names keeps its label and reads as a line of the text.
  expect(read(await sentAs('[Image #1] look', [image, other])).text).toBe(
    '[Image #1] look\n[image]',
  );
  expect(read(await sentAs('', [image])).text).toBe('[image]');
  // Numbered by the conversation: the labels say so, and the history reads them.
  const later = await sentAs('[Image #1] again [Image #7] [Image #8]', [
    { ...image, number: 7 },
    { ...other, number: 8 },
  ]);
  expect(of(later)).toEqual(['[Image #7]', 'AA==', '[Image #8]', 'BB==', expect.any(String)]);
  expect(read(later).text).toBe('[Image #1] again [Image #7] [Image #8]');
  // Written before labels: the images first, then the text.
  const before = { type: 'image', source: { data: 'AA==' } };
  expect(read([before, { type: 'text', text: 'see this' }]).text).toBe('see this\n[image]');
  await runner.close();
});

interface Block {
  type: string;
  text?: string;
  source?: { data: string };
}

test('a message is delivered where the stream says the model reads it, once, or taken back', async () => {
  stream = new AsyncQueue<unknown>();
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  expect(queries.at(-1)?.options).toMatchObject({ extraArgs: { 'replay-user-messages': null } });
  const [first, folded, merged, gone] = [
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000004',
  ] as const;
  for (const id of [first, folded, merged, gone]) await runner.send({ id, text: id });
  cancellable.add(gone);
  expect(await runner.withdraw!(gone)).toBe(true);
  expect(await runner.withdraw!(folded)).toBe(false);

  const replay = (uuid: string) => ({
    type: 'user',
    uuid,
    isReplay: true,
    parent_tool_use_id: null,
    message: { role: 'user', content: 'x' },
  });
  stream.push(replay(first));
  stream.push({
    type: 'user',
    uuid: 'r1',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
  });
  stream.push(replay(folded));
  stream.push({ type: 'system', subtype: 'status', user_message_uuids: [first, folded] });
  stream.push({ type: 'system', subtype: 'status', user_message_uuids: [merged] });
  stream.push(replay(gone));
  stream.close();
  const seen: string[] = [];
  for await (const event of runner.events()) {
    if (event.type === 'delivered') seen.push(event.id);
    if (event.type === 'tool') seen.push(event.status);
  }
  expect(seen).toEqual([first, 'done', folded, merged]);
  expect(await runner.withdraw!(first)).toBe(false);
});

test('the commands leave out what a client cannot call, and a read that hangs or fails gives none', async () => {
  stream = new AsyncQueue<unknown>();
  contextUsage = { totalTokens: 1, rawMaxTokens: 2, isAutoCompactEnabled: false };
  const runner = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  }).start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  stream.push({
    type: 'system',
    subtype: 'init',
    model: 'haiku',
    terminal_slash_commands: ['color'],
  });
  await runner.events()[Symbol.asyncIterator]().next();
  const command = (name: string, rest: object = {}) => ({
    name,
    description: `runs ${name}`,
    argumentHint: '',
    ...rest,
  });
  supported = () =>
    Promise.resolve([
      command('usage', { aliases: ['cost'] }),
      command('clear', { aliases: ['new'] }),
      command('color'),
      command('__internal'),
      command('my prompt (MCP)'),
      command('shop:release', { argumentHint: '<version>' }),
    ]);
  expect(await runner.commands!()).toEqual([
    { name: 'usage', description: 'runs usage', aliases: ['cost'] },
    { name: 'shop:release', description: 'runs shop:release', args: '<version>' },
  ]);
  supported = () => Promise.reject(new Error('closed'));
  expect(await runner.commands!()).toBeUndefined();
  vi.useFakeTimers();
  supported = () => new Promise(() => {});
  const hanging = runner.commands!();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await hanging).toBeUndefined();
  vi.useRealTimers();
  await runner.close();
});

test('a steered message goes in with priority next, a sent one with none', async () => {
  stream = new AsyncQueue<unknown>();
  const runner = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  }).start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  await runner.send({ text: 'first' });
  expect(await runner.steer!({ text: 'now' })).toBe('delivered');
  const sent = prompted![Symbol.asyncIterator]();
  expect((await sent.next()).value).not.toHaveProperty('priority');
  expect((await sent.next()).value).toMatchObject({ priority: 'next' });
  await runner.close();
});

test('the catalogue is the one Claude Code lists, with the efforts each model takes', async () => {
  const harness = claudeCodeHarness({ path: '/opt/claude', env: {}, writeFence: false, hooks });
  catalogue = () => Promise.resolve([]);
  await expect(harness.models()).rejects.toThrow('did not list');
  // Unread, no effort is refused.
  expect(harness.capabilities.effort('haiku')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  const read = claudeCodeHarness({ path: '/opt/claude', env: {}, writeFence: false, hooks });

  catalogue = () =>
    Promise.resolve([
      {
        value: 'fable',
        displayName: 'Fable',
        resolvedModel: 'claude-fable-5-2',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high'],
      },
      { value: 'haiku', displayName: 'Haiku' },
    ]);
  expect(await read.models()).toEqual([
    { id: 'fable', label: 'Fable', resolved: 'claude-fable-5-2', efforts: ['low', 'high'] },
    { id: 'haiku', label: 'Haiku', efforts: [] },
  ]);
  expect(read.capabilities.effort('claude-fable-5-2[1m]')).toEqual(['low', 'high']);
  expect(read.capabilities.effort('haiku')).toEqual([]);
  expect(read.capabilities.effort('claude-next')).toHaveLength(5);
});

test('a dated model takes the same efforts under its short name', () => {
  const catalogue = new ModelCatalogue();
  const haiku = { value: 'haiku', displayName: 'Haiku', description: '' };
  catalogue.keep([{ ...haiku, resolvedModel: 'claude-haiku-4-5-20251001' }]);
  expect(catalogue.efforts('claude-haiku-4-5')).toEqual([]);
  expect(catalogue.efforts('claude-haiku-4-5[1m]')).toEqual([]);
  expect(catalogue.efforts('claude-haiku-4')).toHaveLength(5);
});

test('a catalogue that hangs or fails is waited for once, then tried again behind', async () => {
  let reads = 0;
  vi.useFakeTimers();
  const hangs = new ModelCatalogue(1000, 0);
  const never = () => {
    reads += 1;
    return new Promise<never>(() => {});
  };
  const first = expect(hangs.read(never)).rejects.toThrow('not read yet');
  await vi.advanceTimersByTimeAsync(1000);
  await first;
  // The clock stands still: a second wait would never end.
  await expect(hangs.read(never)).rejects.toThrow('not read yet');
  expect(reads).toBe(1);
  vi.useRealTimers();

  const fails = () => {
    reads += 1;
    return Promise.reject(new Error('no claude'));
  };
  const failing = new ModelCatalogue(1000, 60_000);
  await expect(failing.read(fails)).rejects.toThrow('no claude');
  await expect(failing.read(fails)).rejects.toThrow('not read yet');
  expect(reads).toBe(2);

  const again = new ModelCatalogue(1000, 0);
  await expect(again.read(fails)).rejects.toThrow('no claude');
  const lists = () => Promise.resolve([{ value: 'opus', displayName: 'Opus', description: '' }]);
  await expect(again.read(lists)).rejects.toThrow('not read yet');
  expect(await again.read(lists)).toMatchObject([{ id: 'opus' }]);
});

test("an agent's subagent is not handed what a tool call gives the agent", async () => {
  const asked: (number | undefined)[] = [];
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      ...hooks,
      postToolUse: (_session: string, agent: number | undefined) => {
        asked.push(agent);
        return 'note';
      },
    },
  });
  harness.start({
    cwd: '/run',
    dirs: [],
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'read-only',
    roots: ['/run'],
    permissionMode: 'default',
    agent: { session: 's1', id: 3 },
  });
  const options = queries.at(-1)!.options as {
    hooks: { PostToolUse: { hooks: ((input: object) => Promise<object>)[] }[] };
  };
  const postToolUse = options.hooks.PostToolUse[0]!.hooks[0]!;
  expect(await postToolUse({ hook_event_name: 'PostToolUse', agent_id: 'sub' })).toEqual({});
  expect(await postToolUse({ hook_event_name: 'PostToolUse' })).toEqual({
    hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'note' },
  });
  expect(asked).toEqual([3]);
});

test('a message taken back goes under a new uuid, and is delivered under its own', async () => {
  stream = new AsyncQueue<unknown>();
  const runner = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    writeFence: false,
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
      stop: () => undefined,
    },
  }).start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
    permissionMode: 'default',
  });
  const id = '00000000-0000-4000-8000-000000000009';
  const second = '00000000-0000-8000-0000-000000000009';
  const third = '00000000-0000-9000-0000-000000000009';
  await runner.steer!({ id, text: 'x' });
  cancellable.add(id);
  expect(await runner.withdraw!(id)).toBe(true);
  await runner.steer!({ id, text: 'x' });
  // Only the uuid it went under can be taken back.
  expect(await runner.withdraw!(id)).toBe(false);
  cancellable.add(second);
  expect(await runner.withdraw!(id)).toBe(true);
  await runner.steer!({ id, text: 'x' });
  stream.push({
    type: 'user',
    uuid: third,
    isReplay: true,
    parent_tool_use_id: null,
    message: { role: 'user', content: 'x' },
  });
  stream.close();
  const seen: string[] = [];
  for await (const event of runner.events()) {
    if (event.type === 'delivered') seen.push(event.id);
  }
  expect(seen).toEqual([id]);
});
