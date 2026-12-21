import { expect, test } from 'vite-plus/test';
import { activityLine, workingRow } from '../src/chat/activity.ts';
import { gutterLabel } from '../src/chat/gutter.ts';
import {
  addContext,
  addUserMessage,
  appendHistory,
  appendHistoryEvents,
  applyEvent,
  endTurn,
  formatDuration,
  loadHistory,
  newThread,
  runningTool,
  splitContext,
  visibleItems,
} from '../src/chat/thread.ts';
import {
  failureDetail,
  failureText,
  toolActivity,
  toolDetail,
  toolLine,
  toolTarget,
} from '../src/chat/tools.ts';

const session = 's1';

test('deltas build a message, reasoning joins it, and the final text replaces the deltas', () => {
  const thread = newThread('full');
  applyEvent(thread, { type: 'delta', session, messageId: 'm1', text: 'Po' });
  applyEvent(thread, { type: 'delta', session, messageId: 'm1', text: 'ng' });
  applyEvent(thread, {
    type: 'reasoning',
    session,
    messageId: 'm1',
    text: 'Short.',
    durationMs: 700,
  });
  expect(thread.items).toEqual([
    {
      kind: 'message',
      id: 'm1',
      role: 'assistant',
      text: 'Pong',
      streaming: true,
      reasoning: { text: 'Short.', durationMs: 700 },
    },
  ]);
  applyEvent(thread, {
    type: 'message',
    session,
    messageId: 'm1',
    role: 'assistant',
    text: 'Pong!',
  });
  expect(thread.items[0]).toMatchObject({ text: 'Pong!', streaming: false });
});

test('consecutive tool calls group, and a result keeps the started input', () => {
  const thread = newThread('full');
  const tool = (
    id: string,
    status: 'started' | 'done' | 'failed',
    input: unknown,
    output?: string,
  ) =>
    applyEvent(thread, {
      type: 'tool',
      session,
      id,
      name: id === 't1' ? 'Read' : 'Bash',
      input,
      status,
      ...(output === undefined ? {} : { output }),
    });
  tool('t1', 'started', { file_path: '/repo/src/cache.ts' });
  tool('t1', 'done', null, 'text');
  tool('t2', 'started', { command: 'pnpm test' });
  expect(runningTool(thread)?.id).toBe('t2');
  tool('t2', 'failed', null, '2 tests failed\nmore');
  expect(runningTool(thread)).toBeUndefined();
  applyEvent(thread, { type: 'delta', session, messageId: 'm2', text: 'Fixed' });
  tool('t3', 'started', { command: 'ls' });
  expect(thread.items.map((item) => item.kind)).toEqual(['tools', 'message', 'tools']);
  const group = thread.items[0]!;
  expect(group.kind === 'tools' && group.tools.map((call) => [call.status, call.input])).toEqual([
    ['done', { file_path: '/repo/src/cache.ts' }],
    ['failed', { command: 'pnpm test' }],
  ]);
  expect(group.kind === 'tools' && failureText(group.tools[1]!.output)).toBe('2 tests failed');
});

test('the messages view keeps message text only', () => {
  const thread = newThread('messages');
  addUserMessage(thread, 'u1', 'work');
  applyEvent(thread, { type: 'reasoning', session, messageId: 'm1', text: 'Think.' });
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 't1',
    name: 'Read',
    input: {},
    status: 'started',
  });
  applyEvent(thread, { type: 'delta', session, messageId: 'm2', text: 'Done' });
  endTurn(thread);
  expect(visibleItems(thread).map((item) => item.id)).toEqual(['u1', 'm2']);
  thread.mode = 'full';
  expect(visibleItems(thread)).toHaveLength(4);
  expect(thread.items.at(-1)).toMatchObject({ streaming: false });
});

test('history goes before the live items, without the messages they already hold', () => {
  const thread = newThread('messages');
  addUserMessage(thread, 'sent-1', 'hello');
  loadHistory(thread, [
    { id: 'h1', role: 'user', text: 'before', at: null },
    { id: 'h2', role: 'user', text: 'hello', at: null },
  ]);
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'sent-1']);
  expect(thread.history).toBe('loaded');
});

test('a later history load appends events the live stream never sent', () => {
  const thread = newThread('full');
  loadHistory(thread, [{ id: 'h1', role: 'user', text: 'hello', at: null }]);
  appendHistoryEvents(thread, [
    { id: 'h1', role: 'user', text: 'hello', at: null },
    { id: 'h2', role: 'user', text: 'Agent cache finished', at: null, kind: 'event' },
  ]);
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);
  appendHistoryEvents(thread, [
    { id: 'h2', role: 'user', text: 'Agent cache finished', at: null, kind: 'event' },
  ]);
  expect(thread.items).toHaveLength(2);
});

test('events from the history stay out of the messages view and out of the context split', () => {
  const thread = newThread('messages');
  loadHistory(thread, [
    { id: 'h1', role: 'user', text: 'hello', at: null },
    { id: 'h2', role: 'user', text: 'Agent cache finished', at: null, kind: 'event' },
    { id: 'h3', role: 'assistant', text: 'ok', at: null },
  ]);
  expect(thread.items.map((item) => item.kind)).toEqual(['message', 'event', 'message']);
  expect(visibleItems(thread).map((item) => item.kind)).toEqual(['message', 'message']);
  addUserMessage(thread, 'img', '', [{ mediaType: 'image/png', data: 'QQ==' }]);
  expect(visibleItems(thread).map((item) => item.id)).toContain('img');
  thread.mode = 'full';
  expect(visibleItems(thread).map((item) => item.kind)).toEqual([
    'message',
    'event',
    'message',
    'message',
  ]);
});

test('a transcript read again adds only the entries it did not show', () => {
  const thread = newThread('full');
  const first = [
    { id: 'h1', role: 'user' as const, text: 'hello', at: null },
    { id: 'h2', role: 'assistant' as const, text: 'hi', at: null },
  ];
  loadHistory(thread, first);
  const shown = thread.items[0];
  appendHistory(thread, first);
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);
  appendHistory(thread, [
    ...first.slice(1),
    { id: 'h3', role: 'user', text: '<rucher-context>\nline\n</rucher-context>\n\nnext', at: null },
    { id: 'h4', role: 'assistant', text: 'again', at: null },
  ]);
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2', 'context-h3', 'h3', 'h4']);
  expect(thread.items[0]).toBe(shown);
});

test('tool lines and activity read in a few words', () => {
  expect(toolLine({ name: 'Read', input: { file_path: '/a/b/cache.ts' } })).toEqual({
    verb: 'Read',
    target: 'cache.ts',
  });
  expect(toolLine({ name: 'mcp__rucher__agent_list', input: {} })).toEqual({
    verb: 'agent_list',
    target: null,
  });
  expect(toolActivity({ name: 'Bash', input: { command: 'pnpm test\nmore' } })).toBe(
    'runs pnpm test',
  );
  expect(failureText([{ type: 'text', text: '\nboom' }])).toBe('boom');
  const command = `printf "%s" ok && go mod download && go build ./... && go vet ./... && go test ./...\necho $pipestatus`;
  expect(toolTarget({ command })).toMatch(/…$/);
  expect(toolDetail({ command })).toBe(command);
  expect(toolDetail({ file_path: '/repo/src/cache.ts' })).toBe('/repo/src/cache.ts');
  expect(toolDetail({})).toBeNull();
  const error = `INVALID_DELIVERABLE: ${'the report misses its sections '.repeat(4)}\nsee the contract`;
  expect(failureText(error)).toMatch(/…$/);
  expect(failureDetail([{ type: 'text', text: `\n${error}` }])).toBe(error);
  expect(formatDuration(null)).toBeNull();
  expect(formatDuration(400)).toBe('< 1 s');
  expect(formatDuration(7200)).toBe('7 s');
  expect(formatDuration(95_000)).toBe('1 min 35 s');
});

test("the main's context lines fold before the message they came with, live or from history", () => {
  const thread = newThread('messages');
  addUserMessage(thread, 'u1', 'hello');
  addContext(thread, 'c1', ['agent a launched'], 'prompt');
  addContext(thread, 'c2', ['agent a done'], 'tool-result');
  expect(thread.items.map((item) => item.id)).toEqual(['c1', 'u1', 'c2']);
  expect(visibleItems(thread).map((item) => item.kind)).toEqual(['context', 'message', 'context']);

  const block = '<rucher-context>\nagent a launched\nagent b done\n</rucher-context>\n\nhi';
  expect(splitContext(block)).toEqual({ lines: ['agent a launched', 'agent b done'], text: 'hi' });
  expect(splitContext('hi')).toBeNull();
  const loaded = newThread('messages');
  loadHistory(loaded, [{ id: 'h1', role: 'user', text: block, at: null }]);
  expect(loaded.items).toMatchObject([
    { kind: 'context', lines: ['agent a launched', 'agent b done'] },
    { kind: 'message', role: 'user', text: 'hi' },
  ]);
});

test('the activity line reads the runner: its permission, its running call, its text', () => {
  const thread = newThread('full');
  expect(activityLine(thread, false, undefined)).toBeNull();
  expect(activityLine(undefined, true, undefined)).toBe('⏳ works');
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 't1',
    name: 'Bash',
    input: { command: 'pnpm test' },
    status: 'started',
  });
  expect(activityLine(thread, true, undefined)).toBe('⏳ runs pnpm test');
  expect(
    activityLine(thread, true, { id: 'p1', tool: 'Bash', input: { command: 'rm -rf dist' } }),
  ).toBe('⏸ waits for your permission: Bash rm -rf dist');
});

test('the working row closes the thread while the runner works, or waits on a permission', () => {
  const thread = newThread('full');
  expect(workingRow(thread, false, undefined)).toBeNull();
  expect(workingRow(thread, true, undefined)).toEqual({ waiting: false, text: 'working…' });
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 't1',
    name: 'Bash',
    input: { command: 'pnpm test' },
    status: 'started',
  });
  expect(workingRow(thread, true, undefined)).toEqual({
    waiting: false,
    text: 'working… runs pnpm test',
  });
  expect(
    workingRow(thread, true, { id: 'p1', tool: 'Bash', input: { command: 'rm -rf dist' } }),
  ).toEqual({ waiting: true, text: 'waiting for permission: Bash rm -rf dist' });
});

test('the gutter names the role of each line', () => {
  const message = (role: 'user' | 'assistant') =>
    ({ kind: 'message', id: 'm', role, text: 't', streaming: false, reasoning: null }) as const;
  expect(gutterLabel(message('user'), 'main', false, true)).toBe('›');
  expect(gutterLabel(message('user'), 'plan-a', true, true)).toBe('#');
  expect(gutterLabel(message('user'), 'plan-a', true, false)).toBe('›');
  expect(gutterLabel(message('assistant'), 'plan-a', true, false)).toBe('plan-a');
  expect(gutterLabel({ kind: 'event', id: 'e', text: 'x' }, 'main', false, false)).toBe('server');
  expect(gutterLabel({ kind: 'notice', id: 'n', text: 'x' }, 'main', false, false)).toBe('!');
});

test('a message of kind event is an event line, not a user message', () => {
  const thread = newThread('full');
  applyEvent(thread, {
    type: 'message',
    session: 's',
    messageId: 'launch-request-1',
    role: 'user',
    kind: 'event',
    text: 'Launch request 1: Plan the cache',
  });
  expect(thread.items).toEqual([
    { kind: 'event', id: 'launch-request-1', text: 'Launch request 1: Plan the cache' },
  ]);
});
