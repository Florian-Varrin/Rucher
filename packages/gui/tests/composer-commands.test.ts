import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type NextOptionData } from '@rucher/protocol';
import {
  asTyped,
  type CompletionData,
  harnessName,
  ranked,
  suggest,
} from '../src/chat/complete.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { typedForm, typedOption } from '../src/report/typed.ts';
import { createReport } from '../src/report/store.ts';
import type { Command } from '../src/shell/commands.ts';

interface Host {
  busy: boolean;
  calls: string[];
}

const COMMANDS: Command<Host>[] = [
  { id: 'palette', label: 'Palette', run: () => {} },
  {
    id: 'agent-next',
    namespace: 'agent',
    name: 'next',
    explain: 'act on what waits',
    params: [{ name: 'agent', values: () => [{ value: 'cache' }] }],
    replaces: ['rucher:next'],
    run: (host, args) => void host.calls.push(args),
  },
  {
    id: 'session-stop',
    namespace: 'session',
    name: 'stop',
    explain: 'interrupt',
    was: ['stop'],
    when: (host) => host.busy,
    run: (host) => void host.calls.push('stop'),
  },
  {
    id: 'session-compact',
    namespace: 'session',
    name: 'compact',
    explain: 'summarize',
    params: [{ name: 'focus' }],
    replaces: ['compact'],
    run: () => {},
  },
  { id: 'gui-stream', namespace: 'gui', name: 'stream', explain: 'switch', run: () => {} },
];

const option = (over: Partial<NextOptionData>): NextOptionData => ({
  type: 'close',
  label: 'Close',
  recommended: false,
  ...over,
});
const OPTIONS = [
  option({ type: 'apply', label: 'Apply', recommended: true }),
  option({ type: 'spawn', label: 'Review next', kind: 'review' }),
  option({ type: 'spawn', label: 'Plan next', kind: 'plan' }),
  option({ type: 'later-after', label: 'Later, after redis', after: 'redis' }),
  option({ type: 'send-back', label: 'Send back', target: 'cache' }),
];

const agent = (name: string, status: 'review' | 'running' = 'review') => ({
  name,
  kind: 'implement',
  status,
  actionText: status === 'review' ? 'review it' : null,
});

function data(over: Partial<CompletionData<Host>> = {}, busy = true): CompletionData<Host> {
  return {
    commands: COMMANDS,
    host: { busy, calls: [] },
    agents: [agent('redis-cache', 'running'), agent('cache')],
    ...over,
  };
}

const labels = async (text: string, given = data()) =>
  (await suggest(text, given))?.rows.map((row) => row.label) ?? null;

test('/ lists the namespaces, a namespace its actions', async () => {
  expect(await labels('/')).toEqual(['/agent:', '/session:', '/gui:']);
  expect(await labels('/session:')).toEqual(['/session:stop', '/session:compact']);
  expect(await labels('/session:', data({}, false))).toEqual(['/session:compact']);
  expect(await labels('/st')).toEqual(['/session:stop', '/gui:stream']);
  expect(await labels('/nope')).toBeNull();
  expect(await labels('see /st')).toBeNull();
  expect(await labels('/srv/shop')).toBeNull();
  expect(await suggest('/session:stop', data())).toMatchObject({ complete: true });
  expect(await suggest('/compact', data())).toMatchObject({ complete: true });
  expect((await suggest('/ne', data()))!.rows[0]).toEqual({
    insert: '/agent:next ',
    label: '/agent:next',
    detail: '[agent] · act on what waits',
  });
});

test('an argument replaces only the word being typed', async () => {
  expect(await suggest('/agent:next c', data())).toMatchObject({
    from: 12,
    rows: [{ label: 'cache', insert: 'cache' }],
  });
  expect(await labels('/agent:next \ufffcc')).toBeNull();
});

test('a row says when it would write what is typed already, whatever else is offered', async () => {
  const jobs = ['api-tests', 'api'].map((value) => ({ value }));
  const stop: Command<Host> = {
    id: 'job-stop',
    namespace: 'job',
    name: 'stop',
    explain: 'interrupt what runs',
    params: [{ name: 'job', required: true, values: () => jobs }],
    run: () => {},
  };
  const close: Command<Host> = {
    id: 'session-close',
    namespace: 'session',
    name: 'close',
    explain: 'close and stop its agents',
    run: () => {},
  };
  const given = data({ commands: [...COMMANDS, stop, close] });
  const first = async (text: string) => {
    const { rows, from } = (await suggest(text, given))!;
    return { count: rows.length, typed: asTyped(rows[0]!, from, text) };
  };
  expect(await first('/session:stop')).toEqual({ count: 2, typed: true });
  expect(await first('/job:stop api')).toEqual({ count: 2, typed: true });
  expect(await first('/job:stop ap')).toEqual({ count: 2, typed: false });
  expect(await first('/job:stop')).toMatchObject({ typed: false });
});

test('@ lists the agents then @all, only where it starts the message', async () => {
  expect(await labels('@')).toEqual(['@redis-cache', '@cache', '@all']);
  expect(await labels('@ca')).toEqual(['@cache', '@redis-cache']);
  expect(await labels('@al')).toEqual(['@all']);
  expect(await labels('ask @ca')).toBeNull();
  expect(await labels('@cache go')).toBeNull();
  expect(await labels('@', data({ agents: [] }))).toBeNull();
  const rows = (await suggest('@cache', data()))!;
  expect(rows).toMatchObject({ from: 0, complete: true });
  expect(rows.rows[0]!.insert).toBe('@cache ');
  expect(rows.rows[0]!.detail).toContain('review it');
});

test('names rank exact, then by prefix, then by what they contain', () => {
  expect(ranked(['my-ab', 'abc', 'ab', 'x'], (name) => name, 'AB')).toEqual(['ab', 'abc', 'my-ab']);
});

test('a typed action is its type, then what tells two of them apart', () => {
  expect(OPTIONS.map(typedForm)).toEqual([
    'apply',
    'spawn:review',
    'spawn:plan',
    'later-after:redis',
    'send-back:cache',
  ]);
  expect(typedOption(OPTIONS, 'spawn:plan')).toBe(OPTIONS[2]);
  expect(typedOption(OPTIONS, 'send-back')).toBe(OPTIONS[4]);
  expect(typedOption(OPTIONS, 'spawn')).toBeUndefined();
  expect(typedOption(OPTIONS, 'commit')).toBeUndefined();
});

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
}

test('a typed action is carried out through the option the server lists', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = createReport(desk);
  const { options } = (await report.load(session, 'redis-survey'))!;
  const picked = typedOption(options, 'inject')!;
  expect((await report.next(session, 'redis-survey', picked)).done).toBe(
    'redis-survey injected (1 line).',
  );
  expect(await report.modify(session, 'redis-bench', 'go on')).toBe(
    'redis-bench revises its work.',
  );
  desk.stop();
});

test('the commands of the harness come under their own heading, after Rucher ones', async () => {
  const listed = [
    { name: 'usage', description: 'Show usage\nin detail', aliases: ['cost', 'stats'] },
    { name: 'compact', description: 'replaced by the action' },
    { name: 'session', description: 'named like a namespace' },
    { name: 'status.line', description: 'Set it', args: '<text>' },
    { name: 'shop:release', description: 'x'.repeat(200) },
    { name: 'interrupt', description: 'shares a word with an action' },
  ];
  const harness = { name: harnessName('claude-code'), commands: () => Promise.resolve(listed) };
  const rows = async (text: string) =>
    (await suggest(text, data({ harness })))?.rows.map((row) => [row.group, row.label]);
  expect(await rows('/')).toEqual([
    ['Rucher', '/agent:'],
    ['Rucher', '/session:'],
    ['Rucher', '/gui:'],
    ['Claude Code', '/usage'],
    ['Claude Code', '/session'],
    ['Claude Code', '/status.line'],
    ['Claude Code', '/shop:release'],
    ['Claude Code', '/interrupt'],
  ]);
  expect((await rows('/interrupt'))![0]).toEqual(['Claude Code', '/interrupt']);
  expect((await rows('/interr'))![0]).toEqual(['Rucher', '/session:stop']);
  expect(await rows('/cost')).toEqual([['Claude Code', '/usage']]);
  expect(await rows('/rel')).toEqual([['Claude Code', '/shop:release']]);
  expect(await rows('/shop:r')).toEqual([['Claude Code', '/shop:release']]);
  const [usage] = (await suggest('/usage', data({ harness })))!.rows;
  expect(usage).toMatchObject({ insert: '/usage', detail: 'Show usage' });
  const [status] = (await suggest('/status.', data({ harness })))!.rows;
  expect(status).toMatchObject({ insert: '/status.line ', detail: '<text> · Set it' });
  const [release] = (await suggest('/shop:', data({ harness })))!.rows;
  expect(release!.detail).toHaveLength(90);
  const none = { name: 'Claude Code', commands: () => Promise.resolve([]) };
  expect((await suggest('/st', data({ harness: none })))!.rows.map((row) => row.group)).toEqual([
    undefined,
    undefined,
  ]);
});

test('taking the value of a spaced line writes the whole line in the new form', async () => {
  expect(await suggest('/agent next ca', data())).toEqual({
    from: 0,
    complete: false,
    rows: [{ insert: '/agent:next cache', label: 'cache', detail: '' }],
  });
  expect(await suggest('/agent next cache', data())).toMatchObject({ from: 0, complete: false });
});

test('a plugin named like a namespace: the full name decides', async () => {
  const listed = ['agent:next', 'agent:other', 'gui'].map((name) => ({ name, description: '' }));
  const harness = { name: 'Claude Code', commands: () => Promise.resolve(listed) };
  const rows = async (text: string) =>
    (await suggest(text, data({ harness })))?.rows.map((row) => [row.group, row.label]) ?? null;
  expect(await rows('/agent:')).toEqual([
    ['Rucher', '/agent:next'],
    ['Claude Code', '/agent:other'],
  ]);
  expect(await rows('/agent:ot')).toEqual([['Claude Code', '/agent:other']]);
  expect((await rows('/gui'))![0]).toEqual(['Claude Code', '/gui']);
  expect(await rows('/gui stream')).toBeNull();
  expect((await suggest('/gui stream', data()))!.rows[0]!.insert).toBe('/gui:stream');
});
