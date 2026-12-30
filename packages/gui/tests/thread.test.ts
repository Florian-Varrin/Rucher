import { expect, test, vi } from 'vite-plus/test';
import {
  activityLine,
  canRun,
  currentStep,
  isCompacting,
  turnRuns,
  workingRow,
} from '../src/chat/activity.ts';
import {
  addContext,
  addUserMessage,
  answeredPermission,
  appendHistory,
  applyActions,
  askedPermission,
  appendHistoryEvents,
  applyEvent,
  applyJob,
  endTurn,
  loadHistory,
  mergeTool,
  newThread,
  prependHistory,
  restartThread,
  runningCalls,
  thoughtLabel,
  visibleItems,
  workItems,
  applyReply,
  cutCalls,
  forgetLive,
  openCalls,
} from '../src/chat/thread.ts';
import {
  type Ask,
  failureDetail,
  failureText,
  lineParts,
  rawText,
  replyParts,
  shortArgs,
  toolLabel,
  type ToolState,
  toolState,
  toolSummary,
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
      line: 'uses',
      category: 'other',
      raw: input,
      status,
      ...(output === undefined ? {} : { output }),
    });
  tool('t1', 'started', { file_path: '/repo/src/cache.ts' });
  tool('t1', 'done', null, 'text');
  tool('t2', 'started', { command: 'pnpm test' });
  expect(runningCalls(thread).map((call) => call.id)).toEqual(['t2']);
  tool('t2', 'failed', null, '2 tests failed\nmore');
  expect(runningCalls(thread)).toEqual([]);
  applyEvent(thread, { type: 'delta', session, messageId: 'm2', text: 'Fixed' });
  tool('t3', 'started', { command: 'ls' });
  expect(thread.items.map((item) => item.kind)).toEqual(['tools', 'message', 'tools']);
  const group = thread.items[0]!;
  expect(group.kind === 'tools' && group.tools.map((call) => [call.status, call.raw])).toEqual([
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
    line: 'uses',
    category: 'other',
    raw: {},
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
  loadHistory(thread, {
    messages: [
      { id: 'h1', role: 'user', text: 'before', at: null, context: [] },
      { id: 'h2', role: 'user', text: 'hello', at: null, context: [] },
    ],
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'sent-1']);
  expect(thread.history).toBe('loaded');
});

const replyLine = (id: string, state: 'sent' | 'done' = 'sent') => ({
  id,
  item: 'question:1:1',
  job: null,
  at: '2026-12-02T00:00:00.000Z',
  to: { type: 'agent' as const, name: 'cart' },
  text: 'go on → cart',
  sent: 'go on',
  state,
});

test('a reply line is one line, updated in place from history and live', () => {
  const thread = newThread('messages');
  addUserMessage(thread, 'sent-1', 'hello');
  applyEvent(thread, { type: 'delta', session, messageId: 'm1', text: 'hi there' });
  endTurn(thread);
  applyReply(thread, replyLine('r1', 'done'));
  const entry = (id: string, role: 'user' | 'assistant', body: string) => ({
    id,
    role,
    text: body,
    at: null,
    context: [],
  });
  loadHistory(thread, {
    messages: [
      entry('h1', 'user', 'hello'),
      entry('h2', 'assistant', 'hi there'),
      {
        ...entry('r1', 'assistant', 'go on → cart'),
        kind: 'reply' as const,
        reply: replyLine('r1'),
      },
    ],
  });
  expect(thread.items.map((item) => item.id)).toEqual(['sent-1', 'm1', 'r1']);
  applyReply(thread, { ...replyLine('r1', 'done'), text: 'go on → cart, again' });
  expect(thread.items.at(-1)).toMatchObject({ line: { text: 'go on → cart, again' } });
});

const jobLine = (id: string, at: string, ...texts: string[]) => ({
  id,
  job: 1,
  title: 'Cache',
  text: `a ${texts.at(-1)}`,
  at,
  events: texts.map((text, index) => ({
    id: `${id}-${index}`,
    agent: 'a',
    text,
    at: `2026-12-0${index + 2}T00:00:00.000Z`,
  })),
});
const jobEntry = (id: string, at: string) => ({
  id,
  role: 'assistant' as const,
  kind: 'job' as const,
  text: id,
  at,
  context: [],
});

test("a job's line is updated where it stands, and a page read before the change leaves it", () => {
  const at = '2026-12-02T00:00:00.000Z';
  const thread = newThread('full');
  applyJob(thread, jobLine('job-1', at, 'is planning'));
  applyEvent(thread, {
    type: 'message',
    session: 's1',
    messageId: 'm1',
    role: 'assistant',
    text: 'ok',
  });
  applyJob(thread, jobLine('job-1', at, 'is planning', 'has 2 questions'));
  expect(thread.items.map((item) => item.id)).toEqual(['job-1', 'm1']);
  loadHistory(thread, {
    messages: [jobEntry('job-1', at)],
    jobs: [jobLine('job-1', at, 'is planning')],
    start: 0,
    total: 1,
  });
  expect(thread.items[0]).toMatchObject({ line: { text: 'a has 2 questions' } });
});

test('a typed launch stands before what it started, live and after a reload', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const line = {
    id: 'act-1',
    at,
    text: 'You started',
    message: '/feature dark theme',
    by: 'user' as const,
    agents: [{ name: 'a', known: true }],
    calls: [],
  };
  const live = newThread('messages');
  applyJob(live, jobLine('job-1', at, 'waiting for room'));
  applyActions(live, [line]);
  const reloaded = newThread('messages');
  loadHistory(reloaded, {
    messages: [jobEntry('act-1', at), jobEntry('job-1', at)],
    jobs: [jobLine('job-1', at, 'waiting for room')],
    actions: [line],
    start: 0,
    total: 2,
  });
  for (const thread of [live, reloaded]) {
    expect(visibleItems(thread).map((item) => item.id)).toEqual(['act-1', 'job-1']);
  }
  expect(reloaded.items[0]).toMatchObject({ line: { message: '/feature dark theme' } });
});

test('a job line told late goes where its time puts it, as a reload would', () => {
  const thread = newThread('full');
  const said = (messageId: string, at: string) =>
    applyEvent(
      thread,
      { type: 'message', session: 's1', messageId, role: 'assistant', text: messageId },
      at,
    );
  said('m1', '2026-12-01T00:00:00.000Z');
  said('m2', '2026-12-03T00:00:00.000Z');
  applyJob(thread, jobLine('job-1', '2026-12-02T00:00:00.000Z', 'is planning'));
  expect(thread.items.map((item) => item.id)).toEqual(['m1', 'job-1', 'm2']);
});

test('a job line above the loaded page waits for its chunk, which gives its latest state', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const thread = newThread('full');
  applyJob(thread, jobLine('job-1', at, 'is planning'));
  const line = jobLine('job-1', at, 'is planning', 'finished the plan');
  loadHistory(thread, {
    messages: [{ id: 'h9', role: 'user', text: 'hi', at: '2026-12-05T00:00:00.000Z', context: [] }],
    jobs: [line],
    start: 2,
    total: 3,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h9']);
  applyJob(thread, line);
  expect(thread.items.map((item) => item.id)).toEqual(['h9']);
  prependHistory(thread, { messages: [jobEntry('job-1', at)], jobs: [line], start: 0, total: 3 });
  expect(thread.items.map((item) => item.id)).toEqual(['job-1', 'h9']);
});

test('an event read after the next reply goes before the message that followed it', () => {
  const thread = newThread('full');
  loadHistory(thread, { messages: [], start: 0, total: 0 });
  applyEvent(thread, {
    type: 'message',
    session: 's1',
    messageId: 'sent-1',
    role: 'user',
    text: 'mango',
  });
  applyEvent(thread, {
    type: 'message',
    session: 's1',
    messageId: 'api-2',
    role: 'assistant',
    text: 'mango',
  });
  const entry = (id: string, more: object) =>
    ({ id, role: 'user', text: id, at: null, context: [], ...more }) as never;
  appendHistoryEvents(thread, {
    messages: [
      entry('cut', { kind: 'event', text: 'Interrupted' }),
      entry('sent-1', { text: 'mango' }),
      entry('h4', { role: 'assistant', ref: 'api-2', text: 'mango' }),
    ],
    start: 0,
    total: 3,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['cut', 'sent-1', 'api-2']);
});

test('a later history load appends events the live stream never sent', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [{ id: 'h1', role: 'user', text: 'hello', at: null, context: [] }],
  });
  appendHistoryEvents(thread, {
    messages: [
      { id: 'h1', role: 'user', text: 'hello', at: null, context: [] },
      {
        id: 'h2',
        role: 'user',
        text: 'Agent cache finished',
        at: null,
        kind: 'event',
        context: [],
      },
    ],
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);
  appendHistoryEvents(thread, {
    messages: [
      {
        id: 'h2',
        role: 'user',
        text: 'Agent cache finished',
        at: null,
        kind: 'event',
        context: [],
      },
    ],
  });
  expect(thread.items).toHaveLength(2);
});

test('events from the history stay out of the messages view and out of the context split', () => {
  const thread = newThread('messages');
  loadHistory(thread, {
    messages: [
      { id: 'h1', role: 'user', text: 'hello', at: null, context: [] },
      {
        id: 'h2',
        role: 'user',
        text: 'Agent cache finished',
        at: null,
        kind: 'event',
        context: [],
      },
      { id: 'h3', role: 'assistant', text: 'ok', at: null, context: [] },
    ],
  });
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
    { id: 'h1', role: 'user' as const, text: 'hello', at: null, context: [] },
    { id: 'h2', role: 'assistant' as const, text: 'hi', at: null, context: [] },
  ];
  loadHistory(thread, { messages: first });
  const shown = thread.items[0];
  appendHistory(thread, { messages: first });
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2']);
  appendHistory(thread, {
    messages: [
      ...first.slice(1),
      {
        id: 'h3',
        role: 'user',
        text: 'next',
        at: null,
        context: ['line'],
      },
      { id: 'h4', role: 'assistant', text: 'again', at: null, context: [] },
    ],
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h1', 'h2', 'context-h3', 'h3', 'h4']);
  expect(thread.items[0]).toBe(shown);
});

test('a failed call reads its first line, and its input is shown whole', () => {
  expect(failureText([{ type: 'text', text: '\nboom' }])).toBe('boom');
  expect(rawText({ command: 'ls' })).toBe('{\n  "command": "ls"\n}');
  expect(rawText('ls')).toBe('ls');
  expect(rawText({})).toBeNull();
  expect(rawText(null)).toBeNull();
  expect(lineParts('reads `src/a.ts` now')).toEqual([
    { text: 'reads ', code: false },
    { text: 'src/a.ts', code: true },
    { text: ' now', code: false },
  ]);
  const error = `INVALID_DELIVERABLE: ${'the report misses its sections '.repeat(4)}\nsee the contract`;
  expect(failureText(error)).toMatch(/…$/);
  expect(failureDetail([{ type: 'text', text: `\n${error}` }])).toBe(error);
});

test("the main's context lines fold before the message they came with, live or from history", () => {
  const thread = newThread('messages');
  addContext(thread, 'c1', ['agent a launched'], 'prompt');
  addUserMessage(thread, 'u1', 'hello');
  addContext(thread, 'c2', ['agent a done'], 'tool-result');
  expect(thread.items.map((item) => item.id)).toEqual(['c1', 'u1', 'c2']);
  expect(visibleItems(thread).map((item) => item.kind)).toEqual(['context', 'message', 'context']);

  const loaded = newThread('messages');
  loadHistory(loaded, {
    messages: [
      {
        id: 'h1',
        role: 'user',
        text: 'hi',
        at: null,
        context: ['agent a launched', 'agent b done'],
      },
    ],
  });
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
    line: 'runs `pnpm test`',
    category: 'run',
    target: 'pnpm test',
    raw: { command: 'pnpm test' },
    status: 'started',
  });
  expect(activityLine(thread, true, undefined)).toBe('⏳ running pnpm test');
  expect(
    activityLine(thread, true, {
      id: 'p1',
      tool: 'Bash',
      line: 'runs `rm -rf dist`',
      category: 'run',
      raw: { command: 'rm -rf dist' },
      toolCallId: 'p1',
    }),
  ).toBe('⏸ waits for your permission: runs rm -rf dist');
});

test('the working row closes the thread while the runner works, or waits on a permission', () => {
  expect(workingRow(false, undefined)).toBeNull();
  expect(workingRow(true, undefined)).toEqual({ waiting: false, text: 'Working…' });
  expect(workingRow(true, { line: 'runs `rm -rf dist`' } as never)).toEqual({
    waiting: true,
    text: 'Waiting for permission: runs rm -rf dist',
  });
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

type Entry = Parameters<typeof loadHistory>[1]['messages'][number];

const text = (id: string, role: 'user' | 'assistant', body: string): Entry => ({
  id,
  role,
  text: body,
  at: null,
  context: [],
});
const thought = (id: string, body: string, ms?: number): Entry => ({
  ...text(id, 'assistant', ''),
  reasoning: body,
  ...(ms === undefined ? {} : { reasoningMs: ms }),
});
const call = (
  id: string,
  name: string,
  input: Record<string, string> = {},
  status: 'started' | 'done' | 'failed' = 'done',
): Entry => ({
  ...text(`e-${id}`, 'assistant', ''),
  tools: [{ id, name, line: `uses ${name}`, category: 'other', raw: input, status }],
});

test('a stretch of work between two texts is one item: its thoughts, then its calls', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [
      text('u1', 'user', 'fix it'),
      thought('t1', 'Look first.', 2000),
      call('c1', 'Read', { file_path: '/a/x.ts' }),
      { ...thought('a1', 'Now write.', 3000), text: 'Reading done.' },
      call('c2', 'Edit', { file_path: '/a/x.ts' }),
      thought('t2', 'Check.'),
      text('u2', 'user', 'thanks'),
      call('c3', 'Bash', { command: 'ls' }),
    ],
  });
  expect(thread.items.map((item) => item.kind)).toEqual([
    'message',
    'message',
    'tools',
    'message',
    'tools',
    'message',
    'message',
    'tools',
  ]);
  const view = workItems(thread.items);
  expect(view.map((item) => item.kind)).toEqual([
    'message',
    'work',
    'message',
    'work',
    'message',
    'work',
  ]);
  expect(view[1]).toMatchObject({
    id: 'work-t1',
    thoughts: [{ text: 'Look first.' }, { text: 'Now write.' }],
    tools: [{ id: 'c1' }],
  });
  expect(view[3]).toMatchObject({ thoughts: [{ text: 'Check.' }], tools: [{ id: 'c2' }] });
  expect(view[5]).toMatchObject({ thoughts: [], tools: [{ id: 'c3' }] });
  expect(view[2]).toMatchObject({ text: 'Reading done.' });
});

test('events, context and agent lines end a stretch, and a text with no thinking adds none', () => {
  const thread = newThread('full');
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 'c1',
    name: 'Read',
    line: 'uses',
    category: 'other',
    raw: {},
    status: 'done',
  });
  thread.items.push({ kind: 'event', id: 'ev', text: 'Interrupted' });
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 'c2',
    name: 'Read',
    line: 'uses',
    category: 'other',
    raw: {},
    status: 'done',
  });
  applyEvent(thread, { type: 'delta', session, messageId: 'm1', text: 'Done' });
  applyEvent(thread, { type: 'delta', session, messageId: 'm0', text: '' });
  expect(workItems(thread.items).map((item) => item.kind)).toEqual([
    'work',
    'event',
    'work',
    'message',
  ]);
  expect(workItems([])).toEqual([]);
});

test('a stretch cut at the edge of a chunk joins up once the older chunk is there', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [call('c3', 'Read'), call('c4', 'Read'), text('a9', 'assistant', 'ok')],
    start: 2,
    total: 5,
  });
  expect(workItems(thread.items).map((item) => item.kind)).toEqual(['work', 'message']);
  prependHistory(thread, {
    messages: [
      text('u1', 'user', 'go'),
      thought('t1', 'Hm.'),
      call('c1', 'Read'),
      call('c2', 'Read'),
    ],
    start: 0,
    total: 5,
  });
  const view = workItems(thread.items);
  expect(view.map((item) => item.kind)).toEqual(['message', 'work', 'message']);
  expect(view[1]).toMatchObject({
    thoughts: [{ text: 'Hm.' }],
    tools: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }, { id: 'c4' }],
  });
});

test('the thought row sums the times it has, and names none it lacks', () => {
  expect(
    thoughtLabel([
      { text: 'a', durationMs: 2400 },
      { text: 'b', durationMs: 5600 },
    ]),
  ).toBe('Thought for 8s');
  expect(
    thoughtLabel([
      { text: 'a', durationMs: null },
      { text: 'b', durationMs: 3000 },
    ]),
  ).toBe('Thought for 3s');
  expect(thoughtLabel([{ text: 'a', durationMs: null }])).toBe('Thought');
  expect(thoughtLabel([{ text: 'a', durationMs: 200 }])).toBe('Thought for <1s');
  expect(thoughtLabel([{ text: 'a', durationMs: 95_000 }])).toBe('Thought for 1m 35s');
});

const act = (text: string, now: string, many?: string, key?: string) => ({
  text,
  now,
  ...(many ? { many } : {}),
  ...(key ? { key } : {}),
});
const summed = (id: string, state: ToolState, wording: ReturnType<typeof act>, ask?: Ask) => ({
  ask,
  tool: {
    id,
    name: 'Bash',
    line: 'runs',
    category: 'run' as const,
    act: wording,
    raw: null,
    status: state === 'done' || state === 'failed' ? state : ('started' as const),
    ...(state === 'failed' ? { output: 'Denied from a Rucher client\nmore' } : {}),
  },
  state,
});
const read = (file: string) => act(`read ${file}`, `reading ${file}`, 'read {n} files', file);
const ran = act('ran a command', 'running a command', 'ran {n} commands');

test('a stretch says what was done, one segment per many, a key counting once', () => {
  expect(
    toolSummary([
      summed('1', 'done', read('a.ts')),
      summed('2', 'done', ran),
      summed('3', 'done', read('a.ts')),
      summed('4', 'done', read('b.ts')),
      summed('5', 'done', act('launched nuxt-player', 'launching nuxt-player')),
    ]),
  ).toEqual({
    first: 'Read 2 files',
    rest: ', ran a command, launched nuxt-player',
    statuses: [],
  });
  expect(
    toolSummary([summed('1', 'done', read('a.ts')), summed('2', 'done', read('a.ts'))]).first,
  ).toBe('Read a.ts');
});

test('a call not done never reads as done', () => {
  for (const [state, text] of [
    ['waiting', '⏸ Waiting for your permission: running a command'],
    ['failed', '✗ Failed: running a command · Denied from a Rucher client'],
    ['running', 'Running a command…'],
    ['cut', 'Not finished: running a command'],
  ] as const) {
    expect(toolSummary([summed('1', state, ran)])).toEqual({
      first: '',
      rest: '',
      statuses: [{ state, text }],
    });
  }
  expect(toolSummary([summed('1', 'done', read('a.ts')), summed('2', 'waiting', ran)])).toEqual({
    first: 'Read a.ts',
    rest: '',
    statuses: [{ state: 'waiting', text: '⏸ waiting for your permission: running a command' }],
  });
  const [started] = [summed('1', 'running', ran).tool];
  expect(toolState(started!, true, true)).toBe('waiting');
  expect(toolState(started!, false, true)).toBe('cut');
  expect(toolState({ ...started!, cut: true }, false, false)).toBe('cut');
});

test('a held call says what is asked, a question waits for an answer', () => {
  const asked = summed('1', 'waiting', ran, { line: 'runs `pnpm add ioredis`' });
  expect(toolSummary([asked]).statuses[0]!.text).toBe(
    '⏸ Waiting for your permission: runs pnpm add ioredis',
  );
  const question = {
    line: 'uses AskUserQuestion',
    question: {
      questions: [{ text: 'Which store?', header: '', options: [], multiSelect: false }],
    },
  };
  expect(toolSummary([summed('1', 'waiting', ran, question)]).statuses[0]!.text).toBe(
    '⏸ Waiting for your answer: Which store?',
  );
  expect(workingRow(true, question as never)!.text).toBe('Waiting for your answer: Which store?');
});

test('a call from the live stream stays running until its turn ends or the client loses it', () => {
  const thread = newThread('full');
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 'c1',
    name: 'Bash',
    line: 'runs',
    category: 'run',
    raw: {},
    status: 'started',
  });
  const calls = () => thread.items.flatMap((item) => (item.kind === 'tools' ? item.tools : []));
  expect(calls()[0]!.live).toBe(true);
  forgetLive(thread);
  expect(calls()[0]!.live).toBeUndefined();
});

test('the status view says whether a turn is on, for a terminal session and its agents', () => {
  const view = (turn: string | null, status: string, live = true) =>
    ({
      activity: 'idle',
      view: {
        status: live ? 'running' : 'idle',
        holder: live ? 'terminal' : 'none',
        turn,
        agents: [{ name: 'a', status }],
      },
    }) as never;
  expect(turnRuns(view('working', 'answer'), null)).toBe(true);
  expect(turnRuns(view('waiting', 'answer'), null)).toBe(true);
  expect(turnRuns(view(null, 'running'), null)).toBe(false);
  expect(turnRuns(view(null, 'running'), 'a')).toBe(true);
  expect(turnRuns(view('working', 'answer'), 'a')).toBe(false);
  // Stored by a session that ended.
  expect(turnRuns(view('working', 'running', false), null)).toBe(false);
  expect(turnRuns(view('working', 'running', false), 'a')).toBe(false);
  expect(turnRuns({ activity: 'running', view: null }, null)).toBe(true);
  expect(turnRuns(undefined, null)).toBe(false);
  const terminal = { served: false, running: false };
  expect(canRun({ live: true }, terminal, view(null, 'answer'), null)).toBe(true);
  expect(canRun({ live: true }, terminal, view('working', 'running', false), null)).toBe(false);
  expect(canRun({ live: true }, terminal, view('working', 'running', false), 'a')).toBe(false);
  expect(canRun({}, terminal, view('working', 'answer'), null)).toBe(true);
  expect(canRun({}, { served: true, running: false }, undefined, null)).toBe(false);
  expect(canRun({ live: true }, { served: true, running: false }, undefined, null)).toBe(true);
});

test('a call can run until an answer or a reread message comes after it, or its turn ends', () => {
  const thread = newThread('full');
  const tool = (id: string) =>
    applyEvent(thread, {
      type: 'tool',
      session,
      id,
      name: 'Bash',
      line: 'runs',
      category: 'run',
      raw: {},
      status: 'started',
    });
  tool('c1');
  applyEvent(thread, say('a1', 'assistant', 'Done.'));
  tool('c2');
  // A message sent meanwhile to someone else leaves it running.
  addUserMessage(thread, 'sent-1', '@cache go');
  expect([...openCalls(thread)]).toEqual(['c2']);
  cutCalls(thread);
  const calls = thread.items.flatMap((item) => (item.kind === 'tools' ? item.tools : []));
  expect(calls.map((each) => each.cut)).toEqual([true, true]);
});

test('a message forced into the running turn says it was read during it', () => {
  const thread = newThread('full');
  const queued = (messageId: string, state: 'queued' | 'forced') =>
    applyEvent(thread, { type: 'queued', session, messageId, text: 'x', state, at: '' });
  queued('u1', 'forced');
  queued('u2', 'queued');
  applyEvent(thread, say('u1', 'user', 'x'));
  applyEvent(thread, say('u2', 'user', 'x'));
  expect(thread.items.map((item) => item.kind === 'message' && item.during === true)).toEqual([
    true,
    false,
  ]);
});

test('a reply to the session names it as the recipient, never as a scope', () => {
  const session = { type: 'session' as const, name: null };
  expect(replyParts({ text: 'Allow → session', to: session })).toEqual({
    answer: 'Allow',
    rest: ' · sent to the session',
  });
  expect(replyParts({ text: 'Apply → session is applying cart', to: session }).rest).toBe(
    ' · the session is applying cart',
  );
  expect(replyParts({ text: 'redis → cart', to: { type: 'agent', name: 'cart' } }).rest).toBe(
    ' → cart',
  );
});

test('a long path keeps its end, a command stays whole', () => {
  const tool = { id: 'c', name: 'Read', line: 'reads', raw: null, status: 'done' as const };
  const args = '/home/x/repo/pages/product/[id].vue';
  expect(shortArgs({ ...tool, category: 'read', args })).toBe('…/pages/product/[id].vue');
  expect(shortArgs({ ...tool, category: 'run', args })).toBe(args);
  expect(toolLabel('mcp__rucher__agent_create')).toBe('agent_create');
  expect(toolLabel('mcp__plugin_playwright_playwright__browser_click')).toBe('playwright');
});

test('history entries carry their reasoning and calls, with the error as the output', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [
      thought('t1', 'Why.', 1500),
      {
        ...text('a1', 'assistant', ''),
        tools: [
          {
            id: 'c1',
            name: 'Bash',
            line: 'runs',
            category: 'run',
            raw: { command: 'pnpm test' },
            status: 'failed',
            error: 'exit 1',
          },
          {
            id: 'c2',
            name: 'Read',
            line: 'reads',
            category: 'read',
            raw: { file_path: 'x' },
            status: 'started',
          },
        ],
      },
    ],
  });
  expect(thread.items).toMatchObject([
    { kind: 'message', id: 't1', text: '', reasoning: { text: 'Why.', durationMs: 1500 } },
    {
      kind: 'tools',
      id: 'tools-c1',
      tools: [
        { id: 'c1', status: 'failed', output: 'exit 1', raw: { command: 'pnpm test' } },
        { id: 'c2', status: 'started' },
      ],
    },
  ]);
});

test('the tail the live stream already shows is dropped: texts, calls by id, thinking by text', () => {
  const thread = newThread('full');
  addUserMessage(thread, 'sent-1', 'go');
  applyEvent(thread, {
    type: 'reasoning',
    session,
    messageId: 'live1',
    text: 'Look first.\n\nThen act.',
  });
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 'c1',
    name: 'Read',
    line: 'reads',
    category: 'read',
    raw: { file_path: 'live' },
    status: 'started',
  });
  loadHistory(thread, {
    messages: [
      text('h0', 'user', 'earlier'),
      text('h1', 'user', 'go'),
      thought('h2', 'Look first.'),
      call('c1', 'Read', { file_path: 'trimmed' }, 'done'),
    ],
    start: 10,
    total: 14,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h0', 'sent-1', 'live1', 'tools-c1']);
  expect(thread.items[3]).toMatchObject({
    tools: [{ raw: { file_path: 'live' }, status: 'started' }],
  });
  expect(thread).toMatchObject({ start: 10, total: 14, oldest: 'h0', newest: 'e-c1', loaded: 4 });
});

test('an older chunk goes before the history, without the entries and calls already there', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [text('h5', 'user', 'five'), call('c6', 'Read'), text('h7', 'assistant', 'seven')],
    start: 5,
    total: 8,
  });
  const shown = thread.items[0];
  prependHistory(thread, {
    messages: [
      text('h2', 'user', 'two'),
      text('h3', 'assistant', 'three'),
      text('h4', 'user', 'four'),
      call('c6', 'Read'),
      text('h5', 'user', 'five'),
    ],
    start: 2,
    total: 8,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h2', 'h3', 'h4', 'h5', 'tools-c6', 'h7']);
  expect(thread.items[3]).toBe(shown);
  expect(thread).toMatchObject({ start: 2, total: 8, oldest: 'h2', newest: 'h7', loaded: 8 });
  prependHistory(thread, { messages: [], start: 0, total: 8 });
  expect(thread.start).toBe(0);
});

test('a chunk landing while the turn streams touches the head only', () => {
  const thread = newThread('full');
  loadHistory(thread, { messages: [text('h5', 'user', 'five')], start: 5, total: 6 });
  applyEvent(thread, { type: 'delta', session, messageId: 'live', text: 'Wri' });
  prependHistory(thread, { messages: [text('h4', 'assistant', 'four')], start: 4, total: 6 });
  applyEvent(thread, { type: 'delta', session, messageId: 'live', text: 'ting' });
  expect(thread.items.map((item) => item.id)).toEqual(['h4', 'h5', 'live']);
  expect(thread.items[2]).toMatchObject({ text: 'Writing', streaming: true });
});

test('a job line comes between the history entries, and a live one is not shown twice', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const thread = newThread('full');
  applyJob(thread, jobLine('job-2', '2026-12-05T00:00:00.000Z', 'is planning'));
  loadHistory(thread, {
    messages: [
      jobEntry('job-1', at),
      { ...text('h3', 'user', 'three'), at: '2026-12-03T00:00:00.000Z' },
      jobEntry('job-2', '2026-12-05T00:00:00.000Z'),
    ],
    jobs: [
      jobLine('job-1', at, 'is planning'),
      jobLine('job-2', '2026-12-05T00:00:00.000Z', 'is planning'),
    ],
    start: 0,
    total: 3,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['job-1', 'h3', 'job-2']);
});

test('a job line shown live is not added again when the history stops short of it', () => {
  const at = '2026-12-02T00:00:00.000Z';
  const thread = newThread('full');
  applyJob(thread, jobLine('job-1', at, 'is planning'));
  const event = { ...text('ev1', 'user', 'Interrupted'), kind: 'event' as const };
  const jobs = [jobLine('job-1', at, 'is planning'), jobLine('job-9', at, 'is planning')];
  loadHistory(thread, {
    messages: [event, jobEntry('job-1', at)],
    jobs,
    start: 0,
    total: 2,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['ev1', 'job-1']);
  appendHistoryEvents(thread, { messages: [jobEntry('job-9', at)], jobs, start: 2, total: 3 });
  expect(thread.items.map((item) => item.id)).toContain('job-9');
});

test('refreshes ask after the newest entry: calls get their status, events are added', () => {
  const followed = newThread('full');
  loadHistory(followed, {
    messages: [text('h1', 'user', 'go'), call('c1', 'Bash', { command: 'x' }, 'started')],
    start: 0,
    total: 2,
  });
  appendHistory(followed, {
    messages: [
      call('c1', 'Bash', { command: 'x' }, 'failed'),
      call('c2', 'Read'),
      text('h4', 'assistant', 'done'),
    ],
    start: 1,
    total: 4,
  });
  expect(followed.items.map((item) => item.kind)).toEqual(['message', 'tools', 'message']);
  expect(followed.items[1]).toMatchObject({
    tools: [{ id: 'c1', status: 'failed', raw: { command: 'x' } }, { id: 'c2' }],
  });
  expect(followed).toMatchObject({ newest: 'h4', total: 4, start: 0, loaded: 5 });

  const live = newThread('full');
  loadHistory(live, { messages: [text('h1', 'user', 'go')], start: 0, total: 1 });
  appendHistoryEvents(live, {
    messages: [
      call('c1', 'Read'),
      { ...text('h3', 'user', 'Chat context summarized'), kind: 'event' },
    ],
    total: 3,
  });
  expect(live.items.map((item) => item.id)).toEqual(['h1', 'h3']);
  expect(live).toMatchObject({ newest: 'h3', total: 3, loaded: 3 });
});

test('mergeTool updates a call by id and otherwise joins the last group or starts one', () => {
  const call = (
    id: string,
    name: string,
    raw: unknown,
    status: 'started' | 'done' = 'started',
  ) => ({
    id,
    name,
    line: `uses ${name}`,
    category: 'other' as const,
    raw,
    status,
  });
  const thread = newThread('full');
  mergeTool(thread, call('c1', 'Read', { file_path: 'a' }));
  mergeTool(thread, call('c2', 'Bash', { command: 'b' }));
  mergeTool(thread, { ...call('c1', 'Read', null, 'done'), output: 'x' });
  expect(thread.items).toMatchObject([
    {
      id: 'tools-c1',
      tools: [
        { id: 'c1', name: 'Read', raw: { file_path: 'a' }, status: 'done', output: 'x' },
        { id: 'c2', status: 'started' },
      ],
    },
  ]);
  thread.items.push({ kind: 'event', id: 'e', text: 'x' });
  mergeTool(thread, call('c3', 'Read', {}));
  expect(thread.items.map((item) => item.id)).toEqual(['tools-c1', 'e', 'tools-c3']);
});

test('older chunks drop the entries a thread that streamed before it was opened already shows', () => {
  const thread = newThread('full');
  addUserMessage(thread, 'sent-1', 'go');
  applyEvent(thread, {
    type: 'tool',
    session,
    id: 'c1',
    name: 'Read',
    line: 'uses',
    category: 'other',
    raw: {},
    status: 'done',
  });
  applyEvent(thread, { type: 'delta', session, messageId: 'live', text: 'Answer' });
  loadHistory(thread, {
    messages: [text('h1', 'user', 'go'), call('c1', 'Read'), text('h3', 'assistant', 'Answer')],
    start: 5,
    total: 8,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['sent-1', 'tools-c1', 'live']);
  prependHistory(thread, {
    messages: [text('h0', 'assistant', 'before')],
    start: 4,
    total: 8,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h0', 'sent-1', 'tools-c1', 'live']);
  expect(thread.start).toBe(4);
});

test('a restarted history keeps the live items and replaces the rest', () => {
  const thread = newThread('full');
  loadHistory(thread, { messages: [text('h1', 'user', 'old')], start: 0, total: 1 });
  applyEvent(thread, { type: 'delta', session, messageId: 'live', text: 'Wri' });
  restartThread(thread, {
    messages: [text('n1', 'user', 'new')],
    start: 0,
    total: 1,
    restarted: true,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['n1', 'live']);
  expect(thread).toMatchObject({ oldest: 'n1', newest: 'n1', loaded: 1 });
});

test('older chunks keep entries whose text repeats one already loaded', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [text('h8', 'user', 'ok'), text('h9', 'assistant', 'Done.')],
    start: 3,
    total: 5,
  });
  prependHistory(thread, {
    messages: [
      text('h5', 'user', 'first'),
      text('h6', 'assistant', 'Done.'),
      text('h7', 'user', 'ok'),
    ],
    start: 0,
    total: 5,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h5', 'h6', 'h7', 'h8', 'h9']);
});

test('older chunks keep an entry repeating a live text when the first chunk was all live', () => {
  const thread = newThread('full');
  applyEvent(thread, { type: 'delta', session, messageId: 'live1', text: 'ok' });
  applyEvent(thread, { type: 'delta', session, messageId: 'live2', text: 'Done.' });
  loadHistory(thread, {
    messages: [text('h8', 'assistant', 'ok'), text('h9', 'assistant', 'Done.')],
    start: 3,
    total: 5,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['live1', 'live2']);
  prependHistory(thread, {
    messages: [
      text('h5', 'user', 'first'),
      text('h6', 'assistant', 'Done.'),
      text('h7', 'assistant', 'ok'),
    ],
    start: 0,
    total: 5,
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h5', 'h6', 'h7', 'live1', 'live2']);
});

const say = (messageId: string, role: 'user' | 'assistant', text: string) =>
  ({ type: 'message', session: 's1', messageId, role, text }) as const;
const queue = (messageId: string, text: string) =>
  ({
    type: 'queued',
    session: 's1',
    messageId,
    text,
    at: '2026-01-01T00:00:00Z',
    state: 'queued',
  }) as const;

test('a queued message stays out of the thread until the model reads it, then takes that place', () => {
  const thread = newThread('full');
  applyEvent(thread, say('u1', 'user', 'go'));
  applyEvent(thread, say('a1', 'assistant', 'Looking.'));
  applyEvent(thread, queue('u2', 'also the docs'));
  applyEvent(thread, queue('u3', 'and the changelog'));
  applyEvent(thread, say('a2', 'assistant', 'Still looking.'));
  expect(thread.items.map((item) => item.id)).toEqual(['u1', 'a1', 'a2']);
  expect(thread.queued.map((item) => item.id)).toEqual(['u2', 'u3']);

  applyEvent(thread, say('u2', 'user', 'also the docs'));
  applyEvent(thread, say('a3', 'assistant', 'The docs too.'));
  expect(thread.items.map((item) => item.id)).toEqual(['u1', 'a1', 'a2', 'u2', 'a3']);
  expect(thread.queued.map((item) => item.id)).toEqual(['u3']);

  const withdrawn = { type: 'withdrawn', session: 's1', messageId: 'u3', text: 'x' } as const;
  applyEvent(thread, { ...withdrawn, reason: 'withdrawn' });
  expect(thread.queued).toEqual([]);
  expect(thread.items).toHaveLength(5);
  applyEvent(thread, queue('u4', 'last'));
  applyEvent(thread, { ...withdrawn, messageId: 'u4', text: 'last', reason: 'stopped' });
  expect(thread.items.at(-1)).toMatchObject({
    kind: 'notice',
    text: expect.stringMatching(/last$/),
  });
});

test('history joins the live thread by the ids of the messages, read together or with images', () => {
  const thread = newThread('full');
  applyEvent(thread, say('u1', 'user', 'go'));
  applyEvent(thread, say('a1', 'assistant', 'Done.'));
  applyEvent(thread, say('u2', 'user', 'one'));
  applyEvent(thread, say('u3', 'user', 'two'));
  applyEvent(thread, say('a2', 'assistant', 'Both.'));
  addUserMessage(thread, 'u4', '', [{ mediaType: 'image/png', data: 'QQ==' }]);
  const entry = (id: string, role: 'user' | 'assistant', text: string) => ({
    id,
    role,
    text,
    at: null,
    context: [],
  });
  loadHistory(thread, {
    messages: [
      entry('h0', 'assistant', 'Before.'),
      entry('u1', 'user', 'go'),
      entry('h1', 'assistant', 'Done.'),
      entry('u3', 'user', 'one\ntwo'),
      entry('h2', 'assistant', 'Both.'),
      entry('u4', 'user', '[image]'),
    ],
    queued: [{ messageId: 'u5', text: 'later', at: '2026-01-01T00:00:00Z', state: 'queued' }],
  });
  expect(thread.items.map((item) => item.id)).toEqual(['h0', 'u1', 'a1', 'u2', 'u3', 'a2', 'u4']);
  expect(thread.queued).toEqual([
    { id: 'u5', text: 'later', state: 'queued', at: '2026-01-01T00:00:00Z' },
  ]);
});

test('a compaction is said whether or not a turn runs; a permission still comes first', () => {
  const permission = { line: 'runs `ls`' } as never;
  expect(activityLine(undefined, false, undefined, true)).toBe('⏳ compacting…');
  expect(workingRow(false, undefined, true)).toEqual({
    waiting: false,
    text: 'Compacting…',
  });
  expect(activityLine(undefined, true, permission, true)).toContain('permission');
  expect(workingRow(true, permission, true)?.waiting).toBe(true);
});

test('the snapshot tells a compaction begun before the client came, until an event says more', () => {
  const snapshot = { runners: [{ session: 's1', agent: 'a', compacting: true }] } as never;
  expect(isCompacting({ snapshot, compactions: {} }, 's1', 'a')).toBe(true);
  expect(isCompacting({ snapshot, compactions: {} }, 's1', null)).toBe(false);
  expect(isCompacting({ snapshot, compactions: { 's1/a': false } }, 's1', 'a')).toBe(false);
});

const step = (doing: 'thinking' | 'writing' | 'call' | null, category?: 'edit' | 'run' | 'read') =>
  ({ type: 'progress', session: 's', doing, ...(category ? { category } : {}) }) as const;

const started = (id: string, category: 'run' | 'read', target: string, now: string) =>
  ({
    type: 'tool',
    session: 's',
    id,
    name: 'Any',
    line: `does \`${target}\``,
    category,
    target,
    act: { text: now, now },
    raw: {},
    status: 'started',
  }) as const;

const finished = (id: string) =>
  ({ ...started(id, 'run', 'x', 'x'), raw: null, status: 'done' }) as const;

const rowText = (thread: ReturnType<typeof newThread>) =>
  workingRow(true, undefined, false, thread)!.text;

test('the working row says what is being written', () => {
  const thread = newThread('full');
  expect(rowText(thread)).toBe('Working…');
  const texts = [
    step('thinking'),
    step('writing'),
    step('call', 'edit'),
    step('call', 'run'),
    step('call', 'read'),
    step(null),
  ].map((event) => {
    applyEvent(thread, event);
    return rowText(thread);
  });
  expect(texts).toEqual([
    'Thinking',
    'Writing the answer',
    'Writing a file',
    'Writing a command',
    'Preparing a call',
    'Working…',
  ]);
});

test('the time of a step runs from when this client saw it begin', () => {
  vi.useFakeTimers({ now: 1000 });
  const thread = newThread('full');
  applyEvent(thread, step('thinking'));
  expect(currentStep(thread)).toEqual({ text: 'Thinking', since: 1000 });
  applyEvent(thread, step('writing'));
  expect(currentStep(thread)).toEqual({ text: 'Writing the answer' });

  vi.setSystemTime(3000);
  applyEvent(thread, started('c1', 'run', 'pnpm  test\n--run', 'running a command'));
  expect(currentStep(thread)).toEqual({ text: 'Running pnpm test --run', since: 3000 });
  vi.useRealTimers();
});

test('running calls come before what is written, and are counted until each finishes', () => {
  vi.useFakeTimers({ now: 1000 });
  const thread = newThread('messages');
  applyEvent(thread, started('c1', 'read', 'a.ts', 'reading a.ts'));
  vi.setSystemTime(2000);
  applyEvent(thread, started('c2', 'run', 'pnpm test', 'running a command'));
  applyEvent(thread, step('call', 'edit'));
  expect(currentStep(thread)).toEqual({ text: 'Running 2 calls', since: 1000 });
  applyEvent(thread, finished('c1'));
  expect(currentStep(thread)).toEqual({ text: 'Running pnpm test', since: 2000 });
  applyEvent(thread, finished('c2'));
  expect(rowText(thread)).toBe('Writing a file');
  vi.useRealTimers();
});

test('a permission and a compaction come before the running call', () => {
  const thread = newThread('full');
  applyEvent(thread, started('c1', 'read', 'a.ts', 'reading a.ts'));
  expect(rowText(thread)).toBe('Reading a.ts');
  expect(workingRow(true, undefined, true, thread)!.text).toBe('Compacting…');
  expect(workingRow(true, { line: 'runs `ls`' } as never, true, thread)!.waiting).toBe(true);
});

test('nothing is left of a turn that is over, and a lost connection forgets the time', () => {
  const thread = newThread('full');
  applyEvent(thread, started('c1', 'read', 'a.ts', 'reading a.ts'));
  applyEvent(thread, step('thinking'));
  cutCalls(thread);
  expect(currentStep(thread)).toBeNull();

  const lost = newThread('full');
  applyEvent(lost, step('thinking'));
  applyEvent(lost, started('c2', 'read', 'b.ts', 'reading b.ts'));
  forgetLive(lost);
  expect(currentStep(lost)).toEqual({ text: 'Reading b.ts' });
});

test('a call read from the history shows no time', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [
      {
        id: 'h1',
        role: 'assistant',
        text: '',
        context: [],
        at: '2026-01-01T00:00:00Z',
        tools: [
          {
            id: 'c1',
            name: 'Bash',
            line: 'runs `ls`',
            category: 'run',
            target: 'ls',
            raw: {},
            status: 'started',
          },
        ],
      },
    ],
  });
  expect(currentStep(thread)).toEqual({ text: 'Running ls' });
});

test('a call the row says leaves the line of its group, which can still be opened', () => {
  const ran = { line: 'runs `ls`', act: { text: 'ran a command', now: 'running a command' } };
  const call = (id: string, state: 'running' | 'done') => ({
    tool: {
      id,
      name: 'Bash',
      category: 'run' as const,
      raw: {},
      status: 'started' as const,
      ...ran,
    },
    state,
  });
  expect(toolSummary([call('1', 'running')], true)).toEqual({
    first: '1 call',
    rest: '',
    statuses: [],
  });
  expect(toolSummary([call('1', 'running'), call('2', 'running')], true).first).toBe('2 calls');
  expect(toolSummary([call('1', 'done'), call('2', 'running')], true)).toEqual({
    first: 'Ran a command',
    rest: '',
    statuses: [],
  });
  expect(toolSummary([call('1', 'running')]).statuses).toHaveLength(1);
});

test('a call left unfinished by an earlier turn is not running once a new message opens one', () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [
      {
        id: 'h1',
        role: 'assistant',
        text: '',
        context: [],
        at: '2026-01-01T00:00:00Z',
        tools: [
          {
            id: 'dead',
            name: 'Bash',
            line: 'runs `pnpm test`',
            category: 'run',
            target: 'pnpm test',
            raw: {},
            status: 'started',
          },
        ],
      },
    ],
  });
  addUserMessage(thread, 'u1', 'again');
  applyEvent(thread, step('thinking'));
  expect(rowText(thread)).toBe('Thinking');
  expect(openCalls(thread).has('dead')).toBe(false);

  applyEvent(thread, started('c1', 'read', 'a.ts', 'reading a.ts'));
  expect(rowText(thread)).toBe('Reading a.ts');
});

test('a call seen live stays running past a message that opened no turn of its own', () => {
  const thread = newThread('full');
  applyEvent(thread, started('c1', 'read', 'a.ts', 'reading a.ts'));
  addUserMessage(thread, 'u1', 'also this');
  expect(rowText(thread)).toBe('Reading a.ts');
});

test.each(['before', 'after'])(
  "a call's time starts when its permission is given, asked %s the call shows",
  (order) => {
    vi.useFakeTimers({ now: 1000 });
    const thread = newThread('full');
    const begin = () => applyEvent(thread, started('c1', 'run', 'pnpm test', 'running a command'));
    if (order === 'after') begin();
    askedPermission(thread, 'c1', 'p1');
    if (order === 'before') begin();
    expect(currentStep(thread)).toEqual({ text: 'Running pnpm test' });
    vi.setSystemTime(301_000);
    answeredPermission(thread, 'p1');
    expect(currentStep(thread)).toEqual({ text: 'Running pnpm test', since: 301_000 });
    vi.useRealTimers();
  },
);

test('puts a message read in mid-turn ahead of what followed it', () => {
  const thread = newThread('full');
  const read = { type: 'message', session, role: 'assistant' } as const;
  const tool = { type: 'tool', session, name: 'Read', category: 'read', raw: null } as const;
  applyEvent(thread, { ...read, messageId: 'one', text: 'one' });
  applyEvent(thread, { ...tool, id: 'c1', line: 'reads a', status: 'done' });
  applyEvent(thread, { ...tool, id: 'c2', line: 'reads b', status: 'done' });
  applyEvent(thread, { ...read, messageId: 'reply', text: 'reply' });
  applyEvent(thread, { ...read, role: 'user', messageId: 'asked', text: 'and?', before: 'c2' });
  applyEvent(thread, { ...read, role: 'user', messageId: 'more', text: 'so?', before: 'reply' });
  expect(thread.items.map((item) => item.id)).toEqual([
    'one',
    'tools-c1',
    'asked',
    'tools-c2',
    'more',
    'reply',
  ]);
});
