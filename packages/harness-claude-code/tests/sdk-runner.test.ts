import { expect, test, vi } from 'vite-plus/test';
import type { RunnerEvent } from '@rucher/protocol';
import { AsyncQueue } from '@rucher/core';

const stream = new AsyncQueue<unknown>();

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => ({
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
  }),
  getSessionMessages: () => Promise.resolve([]),
}));

const { claudeCodeHarness } = await import('../src/sdk/index.ts');

test('an interrupt ends the turn as interrupted, not failed', async () => {
  const harness = claudeCodeHarness({
    path: '/opt/claude',
    env: {},
    hooks: { preToolUse: () => undefined, sessionStart: () => undefined },
  });
  const runner = harness.start({
    cwd: '/run',
    dirs: [],
    sessionId: 's1',
    systemAppend: '',
    mcp: { url: 'http://127.0.0.1:9/mcp', token: 't' },
    access: 'main',
    roots: ['/run'],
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
