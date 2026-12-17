import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  nextAgent,
  renderSections,
  renderStatus,
  renderStatusLine,
  resumeSummary,
} from '../src/index.ts';
import { reportSummary } from '../src/kinds.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { SESSION, withSession } from './helpers.ts';

const OTHER = 'a1b2c3d4-0000-4000-8000-000000000002';
const EMPTY = 'a1b2c3d4-0000-4000-8000-000000000003';

function fixture() {
  const { carnet, root } = withSession();
  const report = (name: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, `# ${name}\n\n## For the main\n\nDone.\n`);
    return path;
  };
  const start = (name: string, kind: string, target?: string) =>
    carnet.agents.start(SESSION, { name, task: 't', kind, target });
  const finish = (name: string, hasQuestions = false) =>
    carnet.agents.finish(SESSION, name, { reportPath: report(name), hasQuestions });
  carnet.sessions.name(SESSION, 'shop');
  for (const [name, kind] of [
    ['webhook', 'implement'],
    ['auth', 'research'],
    ['login', 'plan'],
    ['design', 'plan'],
    ['cache', 'plan'],
    ['prose', 'plan'],
    ['tested', 'implement'],
    ['chat', 'research'],
    ['billing', 'implement'],
    ['sso', 'plan'],
    ['waiter', 'plan'],
    ['loose', 'research'],
    ['gone', 'research'],
  ] as const) {
    start(name, kind);
  }
  start('webhook-qa', 'review', 'main');
  finish('webhook');
  finish('auth');
  finish('login');
  finish('design');
  carnet.questions.add(SESSION, 'cache', [
    { text: 'Where?', recommendation: 'Redis' },
    { text: 'TTL?', recommendation: '5 min' },
  ]);
  finish('cache', true);
  finish('prose', true);
  finish('tested');
  carnet.agents.update(SESSION, 'tested', { status: 'test', note: 'run the e2e suite' });
  start('old-check', 'review', 'tested');
  finish('chat');
  carnet.agents.update(SESSION, 'chat', { status: 'discussing' });
  carnet.agents.update(SESSION, 'billing', { status: 'running', note: 'migrating the schema' });
  carnet.agents.promote(SESSION, 'sso', { kind: 'implement' });
  carnet.agents.update(SESSION, 'waiter', { status: 'running', blockedOn: 'billing' });
  carnet.agents.update(SESSION, 'loose', { status: 'running', blockedOn: 'gone' });
  carnet.agents.drop(SESSION, 'gone', 'obsolete');
  carnet.findings.replace(SESSION, 'webhook-qa', [
    { severity: 'suggestion', text: 'rename' },
    { severity: 'blocking', location: 'route.ts:12', text: 'no auth' },
  ]);
  finish('webhook-qa');
  carnet.findings.replace(SESSION, 'old-check', [
    { severity: 'blocking', text: 'a' },
    { severity: 'to_fix', text: 'b' },
  ]);
  finish('old-check');
  carnet.findings.decide(SESSION, 'old-check', [
    { n: 1, decision: 'deferred' },
    { n: 2, decision: 'deferred' },
  ]);
  carnet.agents.reorderQueue(SESSION, ['auth']);
  carnet.table.set(SESSION, { text: 'login plan under review', status: 'review' });
  carnet.turn.start(SESSION);
  const decision = carnet.notes.add({
    kind: 'decision',
    text: 'auth stays in session: SSO partners need cookies',
    session: SESSION,
  });
  carnet.notes.add({
    kind: 'decision',
    text: 'auth stays in the session: SSO partners need cookies',
    session: SESSION,
  });
  carnet.sessions.ensure(OTHER);
  const leak = carnet.notes.add({ kind: 'dead_end', text: 'SSR cache per tenant', session: OTHER });
  carnet.notes.cite(decision.note.id, { why: 'kept it', session: SESSION });
  carnet.notes.drop(leak.note.id, { reason: 'wrong', session: SESSION });
  carnet.agents.start(OTHER, { name: 'docs', task: 't', kind: 'research' });
  carnet.sessions.ensure(EMPTY);
  return { carnet, root };
}

type Made = ReturnType<typeof fixture>;

function mask(made: Made, text: string): string {
  return text.replaceAll(made.root, '<root>').replace(/\b\d\d:\d\d\b/g, 'HH:MM');
}

function tool(name: string) {
  const found = TOOLS.find((definition) => definition.name === name);
  if (!found) throw new Error(name);
  return found;
}

function statusOf(made: Made, id = SESSION, kind?: string) {
  return made.carnet.status.view({ session: id, kind });
}

function sessionView(made: Made, id = SESSION, kind?: string) {
  return statusOf(made, id, kind).sessions[0]!;
}

test('status pane snapshot', () => {
  const made = fixture();
  expect(mask(made, renderStatus(statusOf(made)))).toMatchSnapshot();
  expect(mask(made, renderStatus(statusOf(made, OTHER)))).toMatchSnapshot();
  expect(mask(made, renderStatus(statusOf(made, EMPTY)))).toMatchSnapshot();
});

test('status sections snapshot, per notes mode and kind', () => {
  const made = fixture();
  for (const notes of ['full', 'summary', 'expanded'] as const) {
    expect(renderSections(sessionView(made), { notes })).toMatchSnapshot(notes);
  }
  for (const kind of ['plan', 'review', 'implement']) {
    expect(renderSections(sessionView(made, SESSION, kind))).toMatchSnapshot(kind);
  }
});

test('status line snapshot', () => {
  const made = fixture();
  expect(renderStatusLine(sessionView(made))).toMatchSnapshot('working');
  made.carnet.turn.wait(SESSION);
  expect(renderStatusLine(sessionView(made))).toMatchSnapshot('waiting');
  expect(renderStatusLine(sessionView(made), 'plugin lags')).toMatchSnapshot('lag');
  expect(renderStatusLine(sessionView(made, OTHER))).toMatchSnapshot('other');
  expect(renderStatusLine(sessionView(made, EMPTY))).toMatchSnapshot('empty');
});

test('agent_list, queue and report header snapshot', () => {
  const made = fixture();
  const { carnet } = made;
  const list = (args: Record<string, unknown>) =>
    mask(made, tool('agent_list').run(carnet, SESSION, args as never).text);
  expect(list({})).toMatchSnapshot('all');
  expect(list({ kind: 'review' })).toMatchSnapshot('review');
  expect(tool('agent_list').run(carnet, EMPTY, {} as never).text).toMatchSnapshot('none');
  expect(nextAgent(carnet, SESSION)).toMatchSnapshot('next');
  const headers = ['auth', 'cache', 'design', 'webhook-qa', 'old-check', 'webhook', 'tested'].map(
    (name) => reportSummary(carnet, SESSION, name).split('\n')[0],
  );
  expect(headers).toMatchSnapshot('headers');
  expect(
    tool('queue_reorder').run(carnet, SESSION, { names: ['cache'] } as never).text,
  ).toMatchSnapshot('reorder');
  expect(mask(made, resumeSummary(carnet, carnet.sessions.require(SESSION)))).toMatchSnapshot(
    'resume',
  );
});

test('the status view is plain data: facts only, no rendered text', () => {
  const made = fixture();
  const view = made.carnet.status.view({ all: true });
  expect(structuredClone(view)).toEqual(view);
  expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  expect(view.workspace).toBe('test-workspace');
  expect(view.sessions.map((session) => session.id)).toEqual([OTHER, SESSION]);
  const [, shop] = view.sessions;
  expect(shop?.waiting.map((agent) => agent.name)).toEqual([
    'auth',
    'tested',
    'cache',
    'prose',
    'design',
    'webhook-qa',
    'webhook',
    'chat',
    'old-check',
  ]);
  expect(shop?.agents.find((agent) => agent.name === 'waiter')).toMatchObject({
    status: 'running',
    blockedOn: 'billing',
    blocked: true,
  });
  expect(shop?.agents.find((agent) => agent.name === 'loose')).toMatchObject({
    blockedOn: 'gone',
    blocked: false,
  });
  expect(JSON.stringify(view)).not.toMatch(/[⏳💬❓👀📥🧪]/u);
});

test('a status view of an unknown session is empty', () => {
  const { carnet } = fixture();
  expect(carnet.status.view({ session: 'nope' }).sessions).toEqual([]);
  expect(carnet.status.view({}).sessions).toEqual([]);
});
