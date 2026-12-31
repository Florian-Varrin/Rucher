import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { Carnet, MEMORY_DB, Notices, openDatabase, transaction } from '../src/index.ts';
import { pendingList } from '../src/pending.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

const QUESTION = { text: 'Which store?', recommendation: 'redis' };

function handedIn(status: string, apply: 'auto' | 'human', step?: 'running' | 'done') {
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
  const asks = status === 'answer' || status === 'discussing';
  carnet.agents.start(SESSION, {
    name: 'look',
    task: 't',
    kind: asks ? 'free' : 'research',
    job,
  });
  if (step) {
    carnet.db
      .prepare(
        `INSERT INTO job_steps (job, id, position, definition, status, agent_id, preset_def, kind_def, updated_at)
         SELECT job, 's1', 0, '{"id":"s1","title":"look"}', ?, id, '{}', kind_def, 'now' FROM agents`,
      )
      .run(step);
  }
  const notices = new Notices();
  const newly = () => {
    const session = carnet.sessions.require(SESSION);
    return notices.newly(carnet, session, pendingList(carnet, SESSION, []), true);
  };
  newly();
  const reportPath = join(root, 'look.md');
  writeFileSync(reportPath, '## For the main\n\nDone.\n');
  carnet.agents.finishWith(SESSION, 'look', {
    reportPath,
    ...(asks ? { questions: [QUESTION] } : {}),
  });
  carnet.db.prepare('UPDATE agents SET status = ?').run(status);
  return { carnet, attention: newly() };
}

test.each([
  ['answer', 'auto', 'running', 0],
  ['answer', 'auto', 'done', 1],
  ['answer', 'auto', undefined, 1],
  ['review', 'auto', undefined, 0],
  ['apply', 'auto', undefined, 0],
  ['test', 'auto', undefined, 0],
  ['discussing', 'auto', 'running', 0],
  ['discussing', 'auto', undefined, 1],
  ['apply', 'human', undefined, 1],
] as const)(
  'the view, the entries, the count and the call agree on who waits in %s, apply on %s, step %s',
  (status, apply, step, waiting) => {
    const { carnet, attention } = handedIn(status, apply, step);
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
