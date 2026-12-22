import { type RucherError } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { makeCarnet, SESSION } from './helpers.ts';

const PROVISIONAL = 'a634d82e-3715-494b-815e-b84d7fb2f142';

function split() {
  const made = makeCarnet();
  const { carnet, root } = made;
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  carnet.sessions.ensure(PROVISIONAL, root);
  carnet.agents.start(SESSION, { name: 'shared', task: 'kept', kind: 'plan' });
  carnet.agents.start(PROVISIONAL, { name: 'shared', task: 'duplicate', kind: 'plan' });
  carnet.agents.start(PROVISIONAL, { name: 'moved', task: 'task', kind: 'plan' });
  carnet.table.set(PROVISIONAL, { text: 'review moved', status: 'review' });
  return made;
}

test('merge moves agents, events and the table line, then drops the source', () => {
  const { carnet } = split();
  carnet.sessions.name(PROVISIONAL, 'shop-auth', 'Login flow');
  const result = carnet.sessions.merge(PROVISIONAL, SESSION);
  expect(result).toMatchObject({
    movedAgents: ['moved'],
    closedAgents: ['shared'],
    movedEvents: 2,
    movedTable: true,
  });
  expect(result.session).toMatchObject({
    name: 'shop-auth',
    purpose: 'Login flow',
    kind: 'active',
  });
  expect(
    carnet.agents
      .list(SESSION)
      .map((agent) => agent.name)
      .sort(),
  ).toEqual(['moved', 'shared']);
  expect(carnet.agents.get(SESSION, 'shared')?.task).toBe('kept');
  expect(carnet.agents.list(PROVISIONAL)).toEqual([]);
  expect(carnet.table.get(SESSION)?.text).toBe('review moved');
  expect(carnet.events.read(SESSION, 20).map((event) => event.agent)).toEqual([
    'shared',
    'shared',
    'moved',
  ]);
  expect(carnet.sessions.get(PROVISIONAL)).toMatchObject({ name: null });
  expect(carnet.sessions.get(PROVISIONAL)?.archivedAt).not.toBeNull();
});

test('merge keeps the target table line and name when it has them', () => {
  const { carnet } = split();
  carnet.table.set(SESSION, { text: 'own line' });
  carnet.sessions.name(SESSION, 'main-name');
  carnet.sessions.name(PROVISIONAL, 'other-name');
  const result = carnet.sessions.merge(PROVISIONAL, SESSION);
  expect(result.movedTable).toBe(false);
  expect(result.session.name).toBe('main-name');
  expect(carnet.table.get(SESSION)?.text).toBe('own line');
  expect(carnet.table.get(PROVISIONAL)).toBeUndefined();
});

test('merge dismisses a moving proposal whose name the target already holds', () => {
  const { carnet } = split();
  carnet.launchProposals.request(SESSION, { instruction: 'Keep this proposal' });
  carnet.launchProposals.prepare(SESSION, 1, {
    name: 'redis-cache',
    task: 'Add a Redis cache',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where the reads are slow.',
  });
  carnet.launchProposals.request(PROVISIONAL, { instruction: 'Move this proposal' });
  carnet.launchProposals.prepare(PROVISIONAL, 2, {
    name: 'redis-cache',
    task: 'Add a Redis cache',
    kind: 'research',
    mode: 'cold',
    mission: 'Find where the reads are slow.',
  });
  carnet.sessions.merge(PROVISIONAL, SESSION);
  expect(carnet.launchProposals.require(SESSION, 1).status).toBe('ready');
  expect(carnet.launchProposals.require(SESSION, 2).status).toBe('dismissed');
});

test('merge still moves a proposal whose JSON cannot be read', () => {
  const { carnet, root } = split();
  const other = 'c41d2e6a-7f0e-4a52-9a43-1b6f4b1f2a10';
  carnet.sessions.ensure(other, root);
  carnet.launchProposals.request(other, { instruction: 'Bad proposal' });
  carnet.db
    .prepare(`UPDATE launch_proposals SET status = 'ready', fields = 'not-json' WHERE session = ?`)
    .run(other);
  expect(() => carnet.sessions.merge(other, SESSION)).not.toThrow();
  expect(
    carnet.db
      .prepare('SELECT session, status FROM launch_proposals WHERE session = ?')
      .get(SESSION),
  ).toMatchObject({ session: SESSION, status: 'ready' });
});

test('merge refuses itself and unknown sessions', () => {
  const { carnet } = split();
  const codeOf = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return (error as RucherError).code;
    }
    return 'none';
  };
  expect(codeOf(() => carnet.sessions.merge(SESSION, SESSION))).toBe('SESSION_MERGE_INVALID');
  expect(codeOf(() => carnet.sessions.merge('missing', SESSION))).toBe('SESSION_NOT_FOUND');
  expect(codeOf(() => carnet.sessions.merge(PROVISIONAL, 'missing'))).toBe('SESSION_NOT_FOUND');
  expect(carnet.agents.list(PROVISIONAL)).toHaveLength(2);
});

test('merge closes the duplicates of the source fully, pins and pending steps included', () => {
  const { carnet } = split();
  carnet.agents.reorderQueue(PROVISIONAL, ['shared']);
  carnet.agents.finish(PROVISIONAL, 'shared', { reportPath: 'r.md', hasQuestions: false });
  carnet.db
    .prepare("UPDATE agents SET pending_status = 'review' WHERE session = ? AND name = 'shared'")
    .run(PROVISIONAL);
  const id = carnet.agents.require(PROVISIONAL, 'shared').id;
  carnet.sessions.merge(PROVISIONAL, SESSION);
  const row = carnet.db
    .prepare(
      'SELECT session, status, pending_status, queue_order, blocked_on FROM agents WHERE id = ?',
    )
    .get(id);
  expect(row).toEqual({
    session: SESSION,
    status: 'closed',
    pending_status: null,
    queue_order: null,
    blocked_on: null,
  });
});
