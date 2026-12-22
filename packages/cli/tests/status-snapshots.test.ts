import { expect, test } from 'vite-plus/test';
import { renderStatusView, statusWatch } from '../src/commands/status.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

const OTHER = 'a1b2c3d4-0000-4000-8000-000000000002';
const EMPTY = 'a1b2c3d4-0000-4000-8000-000000000003';

function fixture() {
  const made = makeCarnet();
  const { carnet } = made;
  const start = (name: string, kind: string, target?: string, job?: number) =>
    carnet.agents.start(SESSION, { name, task: 't', kind, target, job });
  const finish = (name: string, hasQuestions = false) =>
    carnet.agents.finish(SESSION, name, { reportPath: `${name}.md`, hasQuestions });
  carnet.sessions.name(SESSION, 'shop');
  const checkout = carnet.jobs.open(SESSION, 'Checkout flow').id;
  start('webhook', 'implement', undefined, checkout);
  start('auth', 'research');
  start('cache', 'plan');
  start('billing', 'implement', undefined, checkout);
  start('waiter', 'plan', undefined, checkout);
  finish('webhook');
  finish('auth');
  carnet.questions.add(SESSION, 'cache', [{ text: 'Where?', recommendation: 'Redis' }]);
  finish('cache', true);
  carnet.agents.update(SESSION, 'billing', { status: 'running', note: 'migrating the schema' });
  carnet.agents.update(SESSION, 'waiter', { status: 'running', blockedOn: 'billing' });
  start('webhook-qa', 'review', 'webhook', checkout);
  carnet.findings.replace(SESSION, 'webhook-qa', [
    { severity: 'blocking', location: 'route.ts:12', text: 'no auth' },
  ]);
  finish('webhook-qa');
  carnet.agents.reorderQueue(SESSION, ['cache']);
  carnet.table.set(SESSION, { text: 'Step 1 — applying', status: 'apply' });
  carnet.turn.wait(SESSION);
  carnet.sessions.ensure(OTHER);
  carnet.sessions.name(OTHER, 'docs');
  carnet.agents.start(OTHER, { name: 'docs', task: 't', kind: 'research' });
  carnet.sessions.ensure(EMPTY);
  return made;
}

function masked(text: string): string {
  return text.replace(/\d\d:\d\d/, 'HH:MM');
}

test('rucher status snapshot, once', () => {
  const { carnet } = fixture();
  expect(masked(renderStatusView(carnet, makeIo(), { session: 'shop' }))).toMatchSnapshot(
    'default',
  );
  expect(masked(renderStatusView(carnet, makeIo(), { session: 'docs' }))).toMatchSnapshot('other');
  expect(
    masked(renderStatusView(carnet, makeIo(), { session: 'shop', kind: 'plan' })),
  ).toMatchSnapshot('kind');
  expect(
    masked(renderStatusView(carnet, makeIo({ columns: 30 }), { session: 'shop' })),
  ).toMatchSnapshot('narrow');
  expect(
    masked(renderStatusView(carnet, makeIo({ color: true }), { session: 'shop' })),
  ).toMatchSnapshot('color');
  expect(
    masked(renderStatusView(carnet, makeIo({ columns: 200 }), { session: 'shop', rows: 14 })),
  ).toMatchSnapshot('rows');
});

test('rucher status --all snapshot', () => {
  const { carnet } = fixture();
  expect(masked(renderStatusView(carnet, makeIo(), { all: true }))).toMatchSnapshot('all');
  expect(
    masked(renderStatusView(carnet, makeIo(), { all: true, kind: 'research' })),
  ).toMatchSnapshot('all kind');
});

test('rucher status --watch first frame snapshot', async () => {
  const { carnet } = fixture();
  const io = makeIo({ rows: 40 });
  const controller = new AbortController();
  const done = statusWatch(carnet, io, {
    session: 'shop',
    intervalMilliseconds: 1000,
    signal: controller.signal,
  });
  controller.abort();
  await done;
  expect(io.output.map((output) => output.replace(/\d\d:\d\d - /, 'HH:MM - '))).toMatchSnapshot();
});
