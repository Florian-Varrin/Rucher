import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test, vi } from 'vite-plus/test';
import {
  createFolds,
  FOLDS,
  type Folds,
  isLineToggle,
  lineKey,
  threadFolds,
  toggleFold,
} from '../src/chat/folds.ts';
import {
  addContext,
  applyEvent,
  applyJob,
  applyReply,
  type HistoryPage,
  loadHistory,
  newThread,
  prependHistory,
  restartThread,
  type Thread,
  workItems,
} from '../src/chat/thread.ts';
import ThreadItem from '../src/chat/ThreadItem.vue';
import { type CommandHost, COMMANDS, dispatch } from '../src/shell/commands.ts';

type Entry = HistoryPage['messages'][number];

const entry = (id: string, more: Partial<Entry>): Entry => ({
  id,
  role: 'assistant',
  text: '',
  at: null,
  context: [],
  ...more,
});

const tool = (id: string) => ({
  id,
  name: 'Read',
  line: `reads \`${id}\``,
  category: 'read' as const,
  raw: { path: id },
  status: 'done' as const,
});

const AT = '2026-01-01T10:00:00Z';
const jobLine = (...texts: string[]) => ({
  id: 'job-3',
  job: 3,
  title: 'Video player',
  text: `nuxt-player ${texts.at(-1)}`,
  at: AT,
  events: texts.map((text, index) => ({ id: `line-${index}`, agent: 'nuxt-player', text, at: AT })),
});

const reply = {
  id: 'reply-1',
  item: null,
  job: null,
  at: '2026-01-01T10:00:01Z',
  to: 'nuxt-player',
  text: 'go',
  sent: 'go',
  state: 'sent',
} as never;

// The same conversation, as the transcript tells it: its own entry ids, the live message ids as `ref`.
const page = (): HistoryPage => ({
  messages: [
    entry('u1', { role: 'user', text: 'fix it', context: ['agent launched'] }),
    entry('h1', { ref: 'api-1', reasoning: 'Look first.' }),
    entry('h2', { ref: 'api-1', tools: [tool('call-1'), tool('call-2')] }),
    entry('h3', { ref: 'api-2', text: 'Found it.' }),
    entry('h4', { ref: 'api-3', tools: [tool('call-3')] }),
    entry('job-3', { kind: 'job', text: 'nuxt-player is planning', at: AT }),
  ],
  jobs: [jobLine('is planning')],
  start: 4,
  total: 10,
});

function live(): Thread {
  const thread = newThread('full');
  addContext(thread, 'context-1', ['agent launched'], 'prompt', 'u1');
  applyEvent(thread, { type: 'message', messageId: 'u1', role: 'user', text: 'fix it' } as never);
  applyEvent(thread, { type: 'reasoning', messageId: 'api-1', text: 'Look first.' } as never);
  for (const id of ['call-1', 'call-2']) {
    applyEvent(thread, { type: 'tool', ...tool(id) } as never);
  }
  applyEvent(thread, {
    type: 'message',
    messageId: 'api-2',
    role: 'assistant',
    text: 'Found it.',
  } as never);
  applyEvent(thread, { type: 'tool', ...tool('call-3') } as never);
  applyJob(thread, jobLine('is planning'));
  applyReply(thread, reply);
  return thread;
}

interface Line {
  members: string[];
  open: boolean;
}

async function lines(thread: Thread, folds: Folds, calls = false): Promise<Line[]> {
  let html = '';
  for (const item of workItems(thread.items)) {
    const app = createSSRApp(ThreadItem, { item, label: '', waiting: () => false });
    app.provide(FOLDS, () => folds);
    html += await renderToString(app);
  }
  return (
    [...html.matchAll(/<[^>]*data-fold="([^"]*)"[^>]*>/g)]
      .map(([head, members]) => ({
        members: members!.split(' '),
        open: head.includes('aria-expanded="true"'),
      }))
      // A call of an open group has its own line, inside it.
      .filter((line) => calls || !line.members[0]!.startsWith('call:'))
  );
}

const openOf = (list: Line[]) => list.filter((line) => line.open).map((line) => line.members[0]);

// What a user does, then everything that happens to a thread while a line stays open.
function changes(): [string, (thread: Thread) => void][] {
  return [
    [
      'a new event',
      (thread) =>
        applyEvent(thread, {
          type: 'message',
          kind: 'event',
          messageId: 'e9',
          text: 'finished',
        } as never),
    ],
    [
      'an event joining the job',
      (thread) => applyJob(thread, jobLine('is planning', 'finished the plan')),
    ],
    [
      'a call joining the last group',
      (thread) => {
        const last = thread.items.findIndex(
          (item) => item.kind === 'tools' && item.tools.some((call) => call.id === 'call-3'),
        );
        (thread.items[last] as Extract<Thread['items'][number], { kind: 'tools' }>).tools.push(
          tool('call-4'),
        );
      },
    ],
    [
      'an older chunk',
      (thread) =>
        prependHistory(thread, {
          messages: [
            entry('o1', { ref: 'api-0', reasoning: 'Older.' }),
            entry('o2', { ref: 'api-0', tools: [tool('call-0')] }),
          ],
          start: 0,
          total: 12,
        }),
    ],
    ['a history reload', (thread) => restartThread(thread, page())],
  ];
}

const LINES = [
  'context:u1',
  'thought:api-1',
  'tool:call-1',
  'tool:call-3',
  'job:job-3',
  'reply:reply-1',
];

test('one line opens alone, and stays so through every change of the thread', async () => {
  for (const [at, first] of LINES.entries()) {
    const thread = live();
    const folds = createFolds();
    const closed = await lines(thread, folds);
    expect(closed.map((line) => line.members[0])).toEqual(LINES);
    expect(openOf(closed)).toEqual([]);
    toggleFold(folds, closed[at]!.members);
    for (const [name, change] of [['nothing', () => {}] as const, ...changes()]) {
      change(thread);
      const open = (await lines(thread, folds)).filter((line) => line.open);
      expect(open.length, `${first} after ${name}`).toBe(1);
      expect(open[0]!.members).toContain(first);
    }
    // Closing takes the members that joined since with it.
    toggleFold(folds, (await lines(thread, folds)).find((line) => line.open)!.members);
    expect(openOf(await lines(thread, folds))).toEqual([]);
    expect([...folds]).toEqual([]);
  }
});

test('a line opened while live stays open once the history replaced it, and back', async () => {
  const folds = createFolds();
  const before = await lines(live(), folds);
  for (const line of before) toggleFold(folds, line.members);
  const read = newThread('full');
  loadHistory(read, page());
  applyReply(read, reply);
  expect((await lines(read, folds)).filter((line) => !line.open)).toEqual([]);
  expect((await lines(live(), folds)).filter((line) => !line.open)).toEqual([]);
});

test('an older chunk joining an open stretch leaves it open', async () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [entry('h2', { ref: 'api-1', tools: [tool('call-2')] })],
    start: 2,
    total: 3,
  });
  const folds = createFolds();
  toggleFold(folds, (await lines(thread, folds))[0]!.members);
  prependHistory(thread, {
    messages: [
      entry('h0', { ref: 'api-0', reasoning: 'First.' }),
      entry('h1', { ref: 'api-0', tools: [tool('call-1')] }),
    ],
    start: 0,
    total: 3,
  });
  expect(await lines(thread, folds)).toEqual([
    { members: ['thought:api-0'], open: false },
    { members: ['tool:call-1', 'tool:call-2'], open: true },
  ]);
});

test('thinking after its own message has a line of its own', async () => {
  const thread = newThread('full');
  loadHistory(thread, {
    messages: [
      entry('h1', { ref: 'api-1', reasoning: 'Before.' }),
      entry('h2', { ref: 'api-1', text: 'Halfway.' }),
      entry('h3', { ref: 'api-1', reasoning: 'After.' }),
    ],
  });
  const folds = createFolds();
  const closed = await lines(thread, folds);
  toggleFold(folds, closed[0]!.members);
  expect((await lines(thread, folds)).map((line) => line.open)).toEqual([true, false]);
});

test('each thread keeps its own lines', () => {
  toggleFold(threadFolds('s/'), ['tool:a']);
  expect(threadFolds('s/').has('tool:a')).toBe(true);
  expect(threadFolds('s/agent').has('tool:a')).toBe(false);
});

const press = (key: string, more: object = {}) => {
  const event = {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    target: null as unknown,
    currentTarget: null as unknown,
    preventDefault: vi.fn(() => {
      event.defaultPrevented = true;
    }),
    stopPropagation: vi.fn(),
    ...more,
  };
  return event;
};

test('a held Enter or Space toggles a line once', () => {
  for (const key of ['Enter', ' ']) {
    const first = press(key, { currentTarget: element(true) });
    lineKey(first as never);
    expect(first.preventDefault).not.toHaveBeenCalled();
    const held = press(key, { repeat: true, currentTarget: element(true) });
    lineKey(held as never);
    expect(held.preventDefault).toHaveBeenCalled();
  }
});

const element = (fold: boolean) => ({ closest: () => (fold ? {} : null), click: vi.fn() });

test('Ctrl+O on a thread line toggles that line only, and never reaches the browser', () => {
  const line = element(true);
  const event = press('o', { ctrlKey: true, target: line, currentTarget: line });
  expect(isLineToggle(event as never)).toBe(true);
  lineKey(event as never);
  expect(line.click).toHaveBeenCalledTimes(1);
  expect(event.preventDefault).toHaveBeenCalled();
  expect(event.stopPropagation).toHaveBeenCalled();
  const held = press('o', { ctrlKey: true, repeat: true, currentTarget: line });
  lineKey(held as never);
  expect(line.click).toHaveBeenCalledTimes(1);
  expect(held.preventDefault).toHaveBeenCalled();
});

test('Ctrl+O away from a line opens the detail, except under a window or the palette', () => {
  const openDetail = vi.fn();
  const host = (canOpenDetail: boolean) => ({ canOpenDetail, openDetail }) as never as CommandHost;
  const ctrlO = () => press('o', { ctrlKey: true, target: element(false) });
  expect(isLineToggle(ctrlO() as never)).toBe(false);
  const run = (can: boolean, modal: boolean) =>
    dispatch(COMMANDS, ctrlO() as never, host(can), { typing: true, modal })?.id;
  // The open item, or the composer with an unsaved plan edit.
  expect(run(true, false)).toBe('detail');
  // The composer with nothing to read.
  expect(run(false, false)).toBeUndefined();
  expect(run(true, true)).toBeUndefined();
  expect(openDetail).toHaveBeenCalledTimes(1);
});

test('Alt+arrows select lines, in a window too, and leave the sessions their Shift', () => {
  const selectLine = vi.fn();
  const host = (canSelectLine: boolean) => ({ canSelectLine, selectLine }) as never as CommandHost;
  const run = (event: object, can = true) =>
    dispatch(COMMANDS, event as never, host(can), { typing: true, modal: true })?.id;
  expect(run(press('ArrowUp', { altKey: true }))).toBe('line-previous');
  expect(run(press('ArrowDown', { altKey: true }))).toBe('line-next');
  expect(selectLine.mock.calls).toEqual([[-1], [1]]);
  // A window without any line keeps the key, as its editor's.
  const free = press('ArrowUp', { altKey: true });
  expect(run(free, false)).toBeUndefined();
  expect(free.preventDefault).not.toHaveBeenCalled();
  expect(run(press('ArrowUp', { altKey: true, shiftKey: true }))).toBeUndefined();
});

test("a job's mark is that of its last event sent to the session, the never sent ones aside", async () => {
  const got = { at: AT, text: 'agent nuxt-player ended' };
  const marked = async (more: object) => {
    const thread = newThread('full');
    const line = jobLine('finished the plan', 'closed');
    Object.assign(line.events[0]!, { received: got });
    Object.assign(line.events[1]!, more);
    applyJob(thread, line);
    const [item] = workItems(thread.items);
    const app = createSSRApp(ThreadItem, { item, label: '', waiting: () => false });
    return (await renderToString(app)).includes('data-testid="received-mark"');
  };
  expect(await marked({})).toBe(true);
  expect(await marked({ pending: true })).toBe(false);
});

test('a call of an open group opens on its own', async () => {
  const thread = live();
  const folds = createFolds();
  toggleFold(folds, ['tool:call-1', 'tool:call-2']);
  toggleFold(folds, ['call:call-2']);
  expect(openOf(await lines(thread, folds, true))).toEqual(['tool:call-1', 'call:call-2']);
});
