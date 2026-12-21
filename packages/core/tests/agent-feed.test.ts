import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  AgentFeed,
  Carnet,
  type Change,
  type CarnetStore,
  MEMORY_DB,
  openDatabase,
} from '../src/index.ts';
import { makeClock, SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

function feedOf(clock: string) {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), {
    now: makeClock(clock),
    env: testHome(),
  });
  const store = { env: {}, db: carnet.db, workspace: () => carnet } as unknown as CarnetStore;
  const change = (entity: string): Change =>
    ({
      seq: 1,
      at: '2026-12-21T09:00:00.000Z',
      workspace: 'w',
      session: SESSION,
      entity,
      id: '1',
      op: 'update',
      payload: null,
    }) as Change;
  return { carnet, root, feed: new AgentFeed(store), change };
}

function serverSession(carnet: Carnet, root: string) {
  carnet.sessions.create({
    id: SESSION,
    kind: 'active',
    name: 'cart',
    cwd: root,
    interface: 'rucher',
  });
}

test('a session that existed before the feed is its baseline: nothing in it is told', () => {
  const { carnet, root, feed, change } = feedOf('2000-01-01T00:00:00.000Z');
  serverSession(carnet, root);
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  expect(feed.observe([change('agent')], 0)).toEqual({ lines: [], attention: [] });
  expect(feed.observe([], 150)).toEqual({ lines: [], attention: [] });

  const report = join(root, 'auth.md');
  writeFileSync(report, '# r\n');
  carnet.agents.finish(SESSION, 'auth', { reportPath: report, hasQuestions: false });
  feed.observe([change('agent')], 1_000);
  const { lines, attention } = feed.observe([], 1_150);
  expect(lines.map((line) => [line.agent, line.text])).toEqual([
    ['auth', expect.stringMatching(/^finished · .*report /)],
  ]);
  expect(attention).toMatchObject([{ agent: 'auth', reason: 'waiting', body: 'auth' }]);
  expect(carnet.agentLines.list(SESSION)).toEqual(lines);
  expect(lines.map((line) => line.at)).toEqual(['2026-12-21T09:00:00.000Z']);
  expect(feed.observe([], 2_150)).toEqual({ lines: [], attention: [] });
});

test('a session created after the feed started tells its first agents, once quiet', () => {
  const { carnet, root, feed, change } = feedOf('2999-01-01T00:00:00.000Z');
  serverSession(carnet, root);
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  expect(feed.observe([change('agent')], 0)).toEqual({ lines: [], attention: [] });
  const { lines } = feed.observe([], 150);
  expect(lines.map((line) => line.text)).toEqual(['launched · implement']);
});

test('a session of a terminal interface is not told', () => {
  const { carnet, root, feed, change } = feedOf('2999-01-01T00:00:00.000Z');
  carnet.sessions.create({ id: SESSION, kind: 'active', name: 'cart', cwd: root });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  feed.observe([change('agent')], 0);
  expect(feed.observe([], 150)).toEqual({ lines: [], attention: [] });
});

test('nothing is read inside a transaction: the session waits for the next poll', () => {
  const { carnet, root, feed, change } = feedOf('2999-01-01T00:00:00.000Z');
  serverSession(carnet, root);
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  feed.observe([change('agent')], 0);
  carnet.db.exec('BEGIN');
  expect(feed.observe([], 500)).toEqual({ lines: [], attention: [] });
  carnet.db.exec('ROLLBACK');
  expect(feed.observe([], 600).lines.map((line) => line.text)).toEqual(['launched · implement']);
});

test('an agent put off until another hands in is told as recalled, not as waiting again', () => {
  const { carnet, root, feed, change } = feedOf('2999-01-01T00:00:00.000Z');
  serverSession(carnet, root);
  carnet.agents.start(SESSION, { name: 'slow', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'asks', task: 't', kind: 'implement' });
  const report = join(root, 'r.md');
  writeFileSync(report, '# r\n');
  carnet.agents.finish(SESSION, 'asks', { reportPath: report, hasQuestions: false });
  carnet.agents.later(SESSION, 'asks', 'slow');
  feed.observe([change('agent')], 0);
  feed.observe([], 150);
  carnet.agents.finish(SESSION, 'slow', { reportPath: report, hasQuestions: false });
  feed.observe([change('agent')], 1_000);
  const { attention } = feed.observe([], 1_150);
  expect(attention.map((item) => `${item.agent} ${item.reason}`).sort()).toEqual([
    'asks recalled',
    'slow waiting',
  ]);
  carnet.agents.update(SESSION, 'slow', { status: 'running' });
  feed.observe([change('agent')], 2_000);
  expect(feed.observe([], 2_150).attention).toEqual([]);
  carnet.agents.finish(SESSION, 'slow', { reportPath: report, hasQuestions: false });
  feed.observe([change('agent')], 3_000);
  expect(feed.observe([], 3_150).attention.map((item) => item.reason)).toEqual(['waiting']);
});
