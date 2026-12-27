import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import {
  AgentFeed,
  Carnet,
  type CarnetStore,
  type Change,
  MEMORY_DB,
  openDatabase,
  transaction,
} from '../src/index.ts';
import { pendingList } from '../src/pending.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const QUESTION = { text: 'Which store?', recommendation: 'redis' };

function handedIn(status: string, apply: 'auto' | 'human') {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const env = testHome();
  const config = join(rucherPaths(env).config, 'config.json');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ autonomy: { gestures: { apply, commit: 'auto' } } }));
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { env });
  carnet.sessions.create({
    id: SESSION,
    kind: 'active',
    name: 'cart',
    cwd: root,
    interface: 'rucher',
  });
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  carnet.agents.start(SESSION, {
    name: 'look',
    task: 't',
    kind: status === 'answer' || status === 'discussing' ? 'free' : 'research',
    job,
  });
  const store = { env, db: carnet.db, workspace: () => carnet } as unknown as CarnetStore;
  const feed = new AgentFeed(store);
  const read = () => {
    feed.observe(
      [
        {
          workspace: 'w',
          session: SESSION,
          entity: 'agent',
          at: new Date().toISOString(),
        } as Change,
      ],
      0,
    );
    return feed.flush(SESSION);
  };
  read();
  const reportPath = join(root, 'look.md');
  writeFileSync(reportPath, '## For the main\n\nDone.\n');
  carnet.agents.finishWith(SESSION, 'look', {
    reportPath,
    ...(status === 'answer' || status === 'discussing' ? { questions: [QUESTION] } : {}),
  });
  carnet.db.prepare('UPDATE agents SET status = ?').run(status);
  return { carnet, attention: read().attention };
}

test.each([
  ['answer', 'auto', 0],
  ['review', 'auto', 0],
  ['apply', 'auto', 0],
  ['test', 'auto', 0],
  ['discussing', 'auto', 0],
  ['apply', 'human', 1],
] as const)(
  'the view, the entries, the count and the call agree on who waits in %s, apply on %s',
  (status, apply, waiting) => {
    const { carnet, attention } = handedIn(status, apply);
    const session = carnet.sessions.require(SESSION);
    expect({
      waiting: carnet.status.session(session).waiting.length,
      entries: pendingList(carnet, SESSION, []).entries.length,
      count: carnet.status.waitingCount(session),
      calls: attention.length,
    }).toEqual({ waiting, entries: waiting, count: waiting, calls: waiting });
  },
);

test('a view read in an action that fails leaves nothing behind', () => {
  const { carnet } = handedIn('review', 'auto');
  const count = () => carnet.status.waitingCount(carnet.sessions.require(SESSION));
  expect(count()).toBe(0);
  expect(() =>
    transaction(carnet.db, () => {
      carnet.passedUp.mark(SESSION, `agent:${carnet.agents.require(SESSION, 'look').id}`, {
        by: 'main',
        why: 'w',
      });
      expect(count()).toBe(1);
      throw new Error('undone');
    }),
  ).toThrow('undone');
  expect(count()).toBe(0);
});
