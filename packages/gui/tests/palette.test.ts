import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { type GotoRow, gotoRows, matchGoto } from '../src/palette/goto.ts';
import Palette from '../src/palette/Palette.vue';
import { createRecents, recording } from '../src/palette/recents.ts';
import { createPalette, type PaletteSources, SEARCH_DELAY_MS } from '../src/palette/results.ts';
import { type FoundSession, foundSessions } from '../src/palette/search.ts';
import { runAction } from '../src/shell/actions.ts';
import type { Command } from '../src/shell/commands.ts';
import type { TreeSession } from '../src/tree/tree.ts';

afterEach(() => vi.useRealTimers());

interface Host {
  ran: string[];
}

function action(
  namespace: string,
  name: string,
  explain: string,
  more: Partial<Command<Host>> = {},
): Command<Host> {
  const run = (host: Host, args: string) =>
    void host.ran.push(`${namespace}:${name} ${args}`.trim());
  return { id: `${namespace}-${name}`, namespace, name, explain, run, ...more };
}

const AGENTS = [{ value: 'api' }, { value: 'web' }];
const ACTIONS: Command<Host>[] = [
  action('gui', 'vim', 'turn vim keys on or off', { keys: [{ code: 'KeyV', alt: true }] }),
  action('agent', 'stop', 'interrupt its turn', {
    params: [{ name: 'agent', required: true, values: () => AGENTS }],
  }),
  action('session', 'rename', 'name this session', { params: [{ name: 'name', required: true }] }),
  action('session', 'compact', 'compact its context', { params: [{ name: 'focus' }] }),
  action('session', 'archive', 'archive it', { confirm: 'Confirm: archive' }),
  action('ref', 'remove', 'detach a document', {
    params: [{ name: 'document', required: true, values: () => Promise.resolve([{ value: '3' }]) }],
  }),
];

const row = (id: string, label: string, more: Partial<GotoRow> = {}): GotoRow => ({
  id,
  label,
  detail: 'session',
  list: 'always',
  run: () => {},
  ...more,
});

function open(sources: Partial<PaletteSources<Host>> = {}, text = '', commands = ACTIONS) {
  const ran: string[] = [];
  const out: string[] = [];
  const registry = { commands, host: { ran } };
  const from: PaletteSources<Host> = { registry, goto: [], recents: [], ...sources };
  const palette = createPalette(() => from, {
    close: () => out.push('close'),
    open: (session, report) => out.push(`open ${session} ${report ?? ''}`.trim()),
    resume: (session) => out.push(`resume ${session}`),
    refused: (why) => out.push(why),
    unlaunched: () => {},
  });
  palette.reset(text);
  const press = (key: string, ctrlKey = false) =>
    palette.key({ key, ctrlKey, preventDefault: () => {} });
  const type = (value: string) => (palette.state.text = value);
  const labels = () => palette.groups.value.flatMap((group) => group.rows.map((one) => one.label));
  const notes = () => palette.groups.value.flatMap((group) => group.note ?? []);
  const hold = () => palette.key({ key: 'Enter', repeat: true, preventDefault: () => {} });
  return { palette, press, hold, type, labels, notes, ran, out };
}

const found = (id: string, more: Partial<FoundSession> = {}): FoundSession => ({
  id,
  workspace: 'shop',
  name: id,
  age: 'past',
  snippet: 'the cache',
  source: 'transcript',
  resumable: false,
  ...more,
});

test('opened empty it shows at most 5 recents and 3 categories, never the action list', () => {
  const goto = Array.from({ length: 8 }, (_, index) => row(`session:${index}`, `shop / ${index}`));
  const recents = [
    'action:gone',
    'session:gone',
    'session:0',
    'action:session-archive',
    'action:gui-vim',
    ...goto.map((one) => one.id),
  ];
  const view = open({ goto, recents, current: '0' });
  expect(view.labels()).toEqual([
    'gui:vim',
    'shop / 1',
    'shop / 2',
    'shop / 3',
    'shop / 4',
    'Actions',
    'Go to',
    'Search',
  ]);
  expect(open({ goto }).labels()).toEqual(['Actions', 'Go to', 'Search']);
});

test('a prefix or a namespace narrows, and Esc goes back a step then closes', () => {
  const view = open({ goto: [row('session:a', 'shop / gui work')] });
  view.press('Enter');
  expect(view.palette.state.text).toBe('/');
  expect(view.labels()).toEqual(['gui:', 'agent:', 'session:', 'ref:']);
  view.press('Enter');
  expect(view.palette.state.text).toBe('/gui:');
  expect(view.labels()).toEqual(['gui:vim']);
  view.press('Escape');
  view.press('Escape');
  expect(view.palette.state.text).toBe('');
  expect(view.out).toEqual([]);
  view.press('Escape');
  expect(view.out).toEqual(['close']);

  view.type('gui');
  expect(view.labels()).toEqual(['gui:vim']);
  view.type('@gui');
  expect(view.labels()).toEqual(['shop / gui work']);
});

test('typing finds every category, 5 per group, and a last row narrows to all', () => {
  const goto = Array.from({ length: 7 }, (_, index) => row(`session:${index}`, `vim ${index}`));
  const view = open({ goto }, 'vim');
  expect(view.labels()).toEqual(['gui:vim', 'vim 0', 'vim 1', 'vim 2', 'vim 3', 'vim 4', '2 more']);
  for (let at = 0; at < 6; at++) view.press('ArrowDown');
  view.press('Enter');
  expect(view.palette.state.text).toBe('@vim');
  expect(view.labels()).toHaveLength(7);
});

test('the arrows move over every row, and letters stay text', () => {
  const view = open({}, '/');
  view.press('ArrowUp');
  expect(view.palette.selected.value?.label).toBe('ref:');
  view.press('ArrowDown');
  view.press('j');
  expect(view.palette.selected.value?.label).toBe('gui:');
});

test('an action runs, asks for its required value, or takes what is typed', () => {
  const run = open({}, 'vim');
  run.press('Enter');
  expect([run.out, run.ran]).toEqual([['close'], ['gui:vim']]);

  const value = open({}, 'agent:stop');
  value.press('Enter');
  expect(value.palette.state.text).toBe('agent:stop ');
  expect(value.labels()).toEqual(['agent:stop api', 'agent:stop web']);
  value.press('ArrowDown');
  value.press('Enter');
  expect(value.ran).toEqual(['agent:stop web']);

  const free = open({}, 'session:rename ');
  expect(free.labels()).toEqual([]);
  expect(free.notes()).toEqual(['Say the name: session:rename <name>']);
  free.type('session:rename new cache');
  free.press('Enter');
  expect(free.ran).toEqual(['session:rename new cache']);

  const optional = open({}, 'session:compact');
  optional.press('Tab');
  expect(optional.palette.state.text).toBe('session:compact ');
  optional.press('Escape');
  optional.press('Enter');
  expect(optional.ran).toEqual(['session:compact']);
});

test('a confirmation takes a second Enter, and moving or typing drops it', () => {
  const view = open({}, 'session:archive');
  view.press('Enter');
  expect(view.ran).toEqual([]);
  view.type('session archiv');
  view.type('session:archive');
  view.press('Enter');
  expect(view.ran).toEqual([]);
  view.press('Enter');
  expect(view.ran).toEqual(['session:archive']);
});

test('a confirmation shows what it will do', () => {
  const view = open({}, 'session:archive');
  view.press('Enter');
  expect(view.palette.state.armed).toBe('session:archive');
  expect(view.out).toEqual([]);
});

test('values the server is asked for show once read', async () => {
  const view = open({}, 'ref:remove ');
  expect(view.notes()).toEqual(['Loading…']);
  await Promise.resolve();
  await Promise.resolve();
  expect(view.labels()).toEqual(['ref:remove 3']);
  view.press('Enter');
  expect(view.ran).toEqual(['ref:remove 3']);
});

test('an action not possible now is offered nowhere, and typed it says why', () => {
  const commands = [action('gui', 'stream', 'the stream', { when: () => false }), ...ACTIONS];
  const view = open({ recents: ['action:gui-stream'] }, '', commands);
  expect(view.labels()).toEqual(['Actions', 'Go to', 'Search']);
  view.type('gui:stream');
  expect(view.labels()).toEqual([]);
  expect(view.notes()).toEqual(['/gui:stream is not available now.']);
});

test('what runs from either way in is a recent, unless refused or confirmed', async () => {
  const saved = new Map<string, string>();
  const recents = createRecents({
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  });
  const commands = recording(
    [...ACTIONS, action('job', 'stop', 'refuses', { run: () => 'No job.' })],
    recents,
  );
  const host: Host = { ran: [] };
  for (const command of commands) await runAction(command, host, 'x');
  expect(recents.list()).toEqual([
    'action:ref-remove',
    'action:session-compact',
    'action:session-rename',
    'action:agent-stop',
    'action:gui-vim',
  ]);
});

test('search starts at two characters, resumes with Ctrl+Enter and opens a report', async () => {
  vi.useFakeTimers();
  const find = vi.fn(async () => [
    found('other'),
    found('dormant', { resumable: true }),
    found('here', { report: 'api' }),
  ]);
  const view = open({ find, current: 'here' }, '?c');
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS);
  expect(find).not.toHaveBeenCalled();
  view.type('?ca');
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS);
  expect(find).toHaveBeenLastCalledWith('ca', false);
  expect(view.labels()).toEqual([
    'shop / here',
    'shop / other',
    'shop / dormant',
    'Search all workspaces',
  ]);
  view.press('Enter', true);
  expect(view.out).toEqual([]);
  view.press('Enter');
  expect(view.out).toEqual(['close', 'open here api']);
  view.press('ArrowDown');
  view.press('ArrowDown');
  view.press('Enter', true);
  expect(view.out.at(-1)).toBe('resume dormant');
  view.press('ArrowDown');
  view.press('Enter');
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS);
  expect(find).toHaveBeenLastCalledWith('ca', true);
});

test('a held Enter neither confirms nor runs the first row of a second step', () => {
  const confirm = open({}, 'session:archive');
  confirm.press('Enter');
  confirm.hold();
  expect([confirm.ran, confirm.out]).toEqual([[], []]);
  const step = open({}, 'agent:stop');
  step.press('Enter');
  step.hold();
  expect([step.palette.state.text, step.ran]).toEqual(['agent:stop ', []]);
});

test('Enter while a search is pending does not widen it', async () => {
  vi.useFakeTimers();
  const find = vi.fn(async () => []);
  const view = open({ find }, 'redis lock');
  view.press('Enter');
  expect(view.palette.state.search.everywhere).toBe(false);
  view.press('ArrowUp');
  view.press('Enter');
  expect(view.palette.state.search.everywhere).toBe(true);
});

test('a replaced name with its argument is offered', () => {
  const commands = [
    action('session', 'compact', 'compact', { params: [{ name: 'focus' }], replaces: ['compact'] }),
  ];
  const view = open({}, '/compact tests', commands);
  expect(view.labels()).toEqual(['compact tests']);
  view.press('Enter');
  expect(view.ran).toEqual(['session:compact tests']);
});

test('a narrowed category without a match says so, whatever the case of a namespace', () => {
  expect(open({}, '/zzz').notes()).toEqual(['No action found.']);
  expect(open({}, '@zzz').notes()).toEqual(['Nothing to go to.']);
  expect(open({}, 'gui foo').notes()).toEqual(['/gui takes an action: /gui:vim.']);
  expect(open({}, 'Gui vim').labels()).toEqual(['gui:vim']);
});

test('one Esc closes once Backspace has brought the empty view back', () => {
  const view = open();
  view.press('Enter');
  view.type('');
  view.press('Escape');
  expect(view.out).toEqual(['close']);
});

test('a name equal to what is typed ranks first', () => {
  const rows = [row('job:1', 'Cache lib'), row('job:2', 'cache')];
  expect(matchGoto('cache', rows).map((one) => one.label)).toEqual(['cache', 'Cache lib']);
});

test('letters alone find an action or a place, after the literal matches', () => {
  const goto = [row('session:a', 'shop / search history'), row('session:b', 'shop / sehi')];
  const view = open({ goto }, 'sehi');
  expect(view.labels()).toEqual(['session:archive', 'shop / sehi', 'shop / search history']);
  view.type('/sehi');
  expect(view.labels()).toEqual(['session:archive']);
  view.type('session arv');
  expect(view.labels()).toEqual(['session:archive']);
  view.press('Enter');
  expect(view.ran).toEqual([]);
  expect(view.palette.state.armed).toBe('session:archive');
});

test('the answer of an old search never replaces that of a newer one', async () => {
  vi.useFakeTimers();
  const answers: ((rows: FoundSession[]) => void)[] = [];
  const view = open({ find: () => new Promise((resolve) => answers.push(resolve)) }, '?old');
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS);
  view.type('?new');
  await vi.advanceTimersByTimeAsync(SEARCH_DELAY_MS);
  answers[1]!([found('new')]);
  answers[0]!([found('old')]);
  await vi.advanceTimersByTimeAsync(0);
  expect(view.labels()).toEqual(['shop / new', 'Search all workspaces']);
});

test('find hits keep their source, and only a report hit names its agent', () => {
  const session = { id: 'a', name: 'a', workspace: 'shop', age: 'past', can: { resume: false } };
  const hit = (source: string, agent?: string) => ({
    session,
    partial: false,
    hits: [{ source, title: '', snippet: 's', at: '', agent }],
  });
  const rows = foundSessions({
    sessions: [hit('report', 'api'), hit('question', 'api'), hit('report')],
  } as never);
  expect(rows.map((one) => [one.source, one.report])).toEqual([
    ['report', 'api'],
    ['question', undefined],
    ['report', undefined],
  ]);
});

test('Go to lists dormant sessions once typed, and the jobs and agents of the session in view', () => {
  const session = (id: string, age: string, view?: object) =>
    ({ id, name: id, age, can: { resume: age === 'dormant' }, view: view ?? null }) as TreeSession;
  const view = { jobs: [{ id: 3, title: 'Cache' }], agents: [{ name: 'api', kind: 'implement' }] };
  const ran: string[] = [];
  const rows = gotoRows({
    tree: [
      {
        name: 'shop',
        sessions: [
          session('one', 'recent', view),
          session('two', 'past', view),
          session('old', 'dormant'),
          session('gone', 'archived'),
        ],
      },
      { name: 'closed', sessions: [session('far', 'recent')] },
    ],
    opened: ['shop'],
    current: 'one',
    places: [{ id: 'message', label: 'Message field', keys: 'Alt+I', run: () => {} }],
    session: (id) => ran.push(id),
    resume: (id) => ran.push(`resume ${id}`),
    job: (key) => ran.push(`job ${key}`),
    agent: (id, name) => ran.push(`${id} ${name}`),
  });
  const shown = (text: string, dormantOnly = false) =>
    open({ goto: rows, current: 'one', dormantOnly }, text).labels();
  expect(shown('@')).toEqual(['shop / one', 'shop / two', 'Cache', 'api', 'Message field']);
  expect(shown('@old')).toEqual(['shop / old']);
  expect(shown('@', true)).toEqual(['shop / old']);
  expect(rows.map((one) => one.id)).toContain('agent:two/api');
  expect(matchGoto('cach', rows).map((one) => one.label)).toEqual(['Cache']);

  const dormant = open({ goto: rows }, '@old');
  dormant.press('Enter', true);
  expect([dormant.out, ran]).toEqual([['close'], ['resume old']]);
});

test('recents keep the newest 20, and a broken or missing storage breaks nothing', () => {
  const saved = new Map<string, string>();
  const recents = createRecents({
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  });
  for (let index = 0; index < 25; index++) recents.record(`session:${index}`);
  recents.record('session:10');
  expect(recents.list()).toHaveLength(20);
  expect(recents.list().slice(0, 2)).toEqual(['session:10', 'session:24']);
  const refuse = () => {
    throw new Error('denied');
  };
  for (const storage of [undefined, { getItem: refuse, setItem: refuse }]) {
    const memory = createRecents(storage);
    memory.record('action:vim');
    expect(memory.list()).toEqual(['action:vim']);
  }
  expect(createRecents({ getItem: () => '{', setItem: () => {} }).list()).toEqual([]);
});

test('the rendered palette shows an action with its key', async () => {
  const html = await renderToString(
    createSSRApp(Palette, {
      open: true,
      registry: { commands: ACTIONS, host: { ran: [] } },
      goto: [],
      recents: [],
      initial: 'vim',
    }),
  );
  expect(html).toMatch(/data-testid="palette-action:gui-vim"[\s\S]*gui:vim[\s\S]*>Alt\+V<\/kbd>/);
});
