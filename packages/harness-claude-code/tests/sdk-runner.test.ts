import { expect, test, vi } from 'vite-plus/test';
import type { RunnerEvent } from '@rucher/protocol';
import { AsyncQueue } from '@rucher/core';

let stream = new AsyncQueue<unknown>();
let contextUsage: unknown;
const queries: { options: Record<string, unknown> }[] = [];

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: { options: Record<string, unknown> }) => {
    queries.push(args);
    return {
      [Symbol.asyncIterator]: () => stream[Symbol.asyncIterator](),
      interrupt: () => {
        stream.push({
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
        });
        return Promise.resolve();
      },
      close: () => stream.close(),
      getContextUsage: () => Promise.resolve(contextUsage),
    };
  },
  getSessionMessages: () => Promise.resolve([]),
}));

const { claudeCodeHarness } = await import('../src/sdk/index.ts');

test('an interrupt ends the turn as interrupted, not failed', async () => {
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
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
  await runner.interrupt();
  const ends: RunnerEvent[] = [];
  for await (const event of runner.events()) {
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
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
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
    hooks: {
      preToolUse: () => undefined,
      postToolUse: () => undefined,
      sessionStart: () => undefined,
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
