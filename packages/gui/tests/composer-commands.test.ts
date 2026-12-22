import { expect, test, vi } from 'vite-plus/test';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { memoryTransportPair, type NextOptionData } from '@rucher/protocol';
import { createCenter } from '../src/center/center.ts';
import { type CompletionData, harnessName, ranked, suggest } from '../src/chat/complete.ts';
import { openGesture } from '../src/desk/actions.ts';
import { createDesk } from '../src/desk/store.ts';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { typedForm, typedOption } from '../src/report/options.ts';
import { createReport } from '../src/report/store.ts';
import ReportCard from '../src/report/ReportCard.vue';
import type { Command } from '../src/shell/commands.ts';
import { slashCall, slashCommands } from '../src/shell/slash.ts';

interface Host {
  busy: boolean;
  calls: string[];
}

const COMMANDS: Command<Host>[] = [
  { id: 'palette', label: 'Palette', run: () => {} },
  {
    id: 'launch',
    label: 'Launch',
    slash: { name: 'agent', args: '[kind]', explain: 'launch', params: ['kind'], routed: true },
    run: () => {},
  },
  {
    id: 'pending',
    label: 'Pending',
    slash: {
      name: 'next',
      args: '[agent] [action]',
      explain: 'act',
      params: ['agent', 'action'],
      run: (host, args) =>
        args === 'ghost' ? 'ghost does not wait' : (host.calls.push(args), null),
    },
    run: () => {},
  },
  {
    id: 'stop',
    label: 'Stop',
    slash: { name: 'stop', explain: 'stop' },
    when: (host) => host.busy,
    run: (host) => void host.calls.push('stop'),
  },
  { id: 'stream', label: 'Stream', slash: { name: 'stream', explain: 'switch' }, run: () => {} },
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

function data(over: Partial<CompletionData> = {}, busy = true): CompletionData {
  return {
    commands: slashCommands(COMMANDS, { busy, calls: [] }),
    kinds: ['plan', 'implement', 'review'],
    agents: [agent('redis-cache', 'running'), agent('cache')],
    waiting: [agent('cache')],
    options: () => Promise.resolve(OPTIONS),
    ...over,
  };
}

const labels = async (text: string, given = data()) =>
  (await suggest(text, given))?.rows.map((row) => row.label) ?? null;

test('/ lists the commands available now, by prefix', async () => {
  expect(await labels('/')).toEqual(['/agent', '/next', '/stop', '/stream']);
  expect(await labels('/st')).toEqual(['/stop', '/stream']);
  expect(await labels('/st', data({}, false))).toEqual(['/stream']);
  expect(await labels('/nope')).toBeNull();
  expect(await labels('see /st')).toBeNull();
  expect(await suggest('/stop', data())).toMatchObject({ complete: true });
  expect((await suggest('/ne', data()))!.rows[0]).toEqual({
    insert: '/next ',
    label: '/next',
    detail: '[agent] [action] · act',
  });
});

test('/agent lists the kinds, for its first word only', async () => {
  expect(await labels('/agent ')).toEqual(['plan', 'implement', 'review']);
  expect(await suggest('/agent pl', data())).toMatchObject({
    from: 7,
    rows: [{ label: 'plan' }, { label: 'implement' }],
  });
  expect(await labels('/agent plan c')).toBeNull();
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

test('/next completes a waiting agent, then the actions the server offers on it', async () => {
  expect(await labels('/next ')).toEqual(['cache']);
  expect(await labels('/next @c')).toEqual(['@cache']);
  expect(await labels('/next cache ')).toEqual([
    'apply',
    'spawn:review',
    'spawn:plan',
    'later-after:redis',
    'send-back:cache',
  ]);
  expect(await labels('/next @cache sp')).toEqual(['spawn:review', 'spawn:plan']);
  expect((await suggest('/next cache ap', data()))!.rows[0]).toEqual({
    insert: 'apply',
    label: 'apply',
    detail: 'Apply (Recommended)',
  });
  const options = vi.fn(() => Promise.resolve(OPTIONS));
  expect(await labels('/next redis-cache ', data({ options }))).toBeNull();
  expect(options).not.toHaveBeenCalled();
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

test('a known command runs or says why not; any other goes to the harness', async () => {
  const host: Host = { busy: false, calls: [] };
  const commands = slashCommands(COMMANDS, host);
  expect(slashCall('/review the diff', commands)).toBeNull();
  expect(slashCall('add /stop', commands)).toBeNull();
  expect(slashCall('/stop', commands)).toEqual({
    type: 'notice',
    text: '/stop is not available now.',
  });
  expect(slashCall('/stream it all', commands)).toEqual({
    type: 'notice',
    text: '/stream takes no argument.',
  });
  const call = slashCall(' /next cache apply ', commands);
  if (call?.type !== 'run') throw new Error('not run');
  expect(await call.command.run(call.args)).toBeNull();
  expect(host.calls).toEqual(['cache apply']);
  expect(await call.command.run('ghost')).toBe('ghost does not wait');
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
    editText: () => Promise.resolve(null),
  };
}

test('an action opens the report card with its option, whatever card the agent has', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const survey = view.agents.find((item) => item.name === 'redis-survey')!;
  const center = createCenter();
  await openGesture(desk, center, view.id, survey, true, 'report', 'inject');
  expect(center.state.view).toEqual({
    type: 'report',
    session: view.id,
    agent: 'redis-survey',
    pick: 'inject',
  });
  expect(center.state.asked).toBe(1);

  const report = createReport(desk);
  const { options } = (await report.load(view.id, 'redis-survey'))!;
  const picked = typedOption(options, 'inject')!;
  expect((await report.next(view.id, 'redis-survey', picked)).done).toBe(
    'redis-survey injected (1 line).',
  );
  expect(await report.modify(view.id, 'redis-bench', 'go on')).toBe(
    'redis-bench revises its work.',
  );
  const html = await renderToString(
    createSSRApp(ReportCard, { desk, session: view.id, agent: 'redis-review', pick: 'apply' }),
  );
  expect(html).toContain('data-testid="report-card"');
  desk.stop();
});

test('the commands of the harness come under their own heading, after Rucher ones', async () => {
  const listed = [
    { name: 'usage', description: 'Show usage\nin detail', aliases: ['cost', 'stats'] },
    { name: 'stop', description: "the harness's own" },
    { name: 'status.line', description: 'Set it', args: '<text>' },
    { name: 'shop:release', description: 'x'.repeat(200) },
  ];
  const harness = { name: harnessName('claude-code'), commands: () => Promise.resolve(listed) };
  const rows = async (text: string, busy = true) =>
    (await suggest(text, data({ harness }, busy)))?.rows.map((row) => [row.group, row.label]);
  expect(await rows('/')).toEqual([
    ['Rucher', '/agent'],
    ['Rucher', '/next'],
    ['Rucher', '/stop'],
    ['Rucher', '/stream'],
    ['Claude Code', '/usage'],
    ['Claude Code', '/status.line'],
    ['Claude Code', '/shop:release'],
  ]);
  expect(await rows('/sto', false)).toBeUndefined();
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
