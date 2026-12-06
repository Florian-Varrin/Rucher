import { expect, test } from 'vite-plus/test';
import type { CarnetError } from '../src/index.ts';
import { attachmentInput } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

const OTHER = 'a634d82e-3715-494b-815e-b84d7fb2f142';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as CarnetError).code;
  }
}

test('a reused name keeps the closed agent with its questions, findings and events', () => {
  const { carnet } = withSession();
  const first = carnet.agents.start(SESSION, { name: 'cache', task: 'first', kind: 'plan' });
  carnet.questions.add(SESSION, 'cache', [{ text: 'TTL?', recommendation: '5 min' }]);
  carnet.agents.drop(SESSION, 'cache');
  expect(
    codeOf(() => carnet.agents.start(SESSION, { name: 'cache', task: 'x', kind: 'plan' })),
  ).toBeUndefined();
  const second = carnet.agents.require(SESSION, 'cache');
  expect(second.id).not.toBe(first.id);
  expect(second.task).toBe('x');
  expect(carnet.questions.list(SESSION, 'cache')).toEqual([]);
  expect(carnet.agents.byId(first.id)).toMatchObject({ status: 'closed', task: 'first' });
  expect(
    carnet.events
      .read(SESSION, 20)
      .filter((event) => event.agent === 'cache')
      .map((event) => [event.type, event.agentId]),
  ).toEqual([
    ['started', first.id],
    ['dropped', first.id],
    ['started', second.id],
  ]);
  expect(
    codeOf(() => carnet.agents.start(SESSION, { name: 'cache', task: 'y', kind: 'plan' })),
  ).toBe('AGENT_EXISTS');
  carnet.agents.drop(SESSION, 'cache');
  expect(carnet.agents.get(SESSION, 'cache')?.id).toBe(second.id);
  expect(carnet.agents.list(SESSION, { includeClosed: true })).toHaveLength(2);
});

test('a new agent records its backend, context, mission and attachments', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'login', task: 't', kind: 'implement' });
  const agent = carnet.agents.start(SESSION, {
    name: 'login-check',
    task: 't',
    kind: 'review',
    target: 'main',
    mission: '  Check the login flow  ',
    attachments: [
      { type: 'ref', id: 4 },
      { type: 'notes', query: 'login' },
    ],
  });
  expect(agent).toMatchObject({
    backend: 'claude',
    model: null,
    context: 'cold',
    mission: 'Check the login flow',
    attachments: [
      { type: 'ref', id: 4 },
      { type: 'notes', query: 'login' },
    ],
    kindDef: { name: 'review', layer: 'built-in', mode: 'cold', target: 'required' },
    produced: null,
    recommendedThen: null,
  });
  expect(carnet.agents.get(SESSION, 'login')?.context).toBeNull();
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, {
        name: 'bad',
        task: 't',
        kind: 'plan',
        attachments: [{ type: 'notes' } as never],
      }),
    ),
  ).toBe('INVALID_JSON');
});

test('finish stores what the agent produced and recommends; promotion moves them to its event', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, {
    name: 'cache',
    task: 't',
    kind: 'research',
    kindDef: { name: 'research', produces: ['report'] },
  });
  const finished = carnet.agents.finish(SESSION, 'cache', {
    reportPath: '/r.md',
    hasQuestions: false,
    produced: ['report'],
    recommendedThen: { then: 'promote plan', reason: 'needs choices' },
  });
  expect(finished).toMatchObject({
    produced: ['report'],
    recommendedThen: { then: 'promote plan', reason: 'needs choices' },
  });
  expect(
    codeOf(() =>
      carnet.agents.finish(SESSION, 'cache', {
        reportPath: '/r.md',
        hasQuestions: false,
        produced: ['poem' as never],
      }),
    ),
  ).toBe('INVALID_JSON');
  const promoted = carnet.agents.promote(SESSION, 'cache', {
    kind: 'plan',
    kindDef: { name: 'plan', produces: ['questions', 'plan'] },
  });
  expect(promoted).toMatchObject({
    kind: 'plan',
    kindDef: { name: 'plan', produces: ['questions', 'plan'] },
    produced: null,
    recommendedThen: null,
  });
  const event = carnet.events.read(SESSION, 20).find((item) => item.type === 'promoted');
  expect(event?.payload).toEqual({
    from: 'research',
    to: 'plan',
    kind_def: { name: 'research', produces: ['report'] },
    produced: ['report'],
    recommended_then: { then: 'promote plan', reason: 'needs choices' },
  });
  expect(carnet.agents.kindHistory(promoted.id).map((step) => [step.kind, step.kindDef])).toEqual([
    ['research', { name: 'research', produces: ['report'] }],
    ['plan', { name: 'plan', produces: ['questions', 'plan'] }],
  ]);
});

test('a JSON column another version wrote reads as absent', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.db
    .prepare(
      'UPDATE agents SET attachments = \'[{"type":"hologram"}]\', produced = \'nope\' WHERE id = ?',
    )
    .run(agent.id);
  expect(carnet.agents.byId(agent.id)).toMatchObject({ attachments: null, produced: null });
});

test('an attachment input takes agent names and documents by path', () => {
  expect(
    attachmentInput.safeParse({ type: 'deliverable', agent: 'cache', section: 'plan' }).success,
  ).toBe(true);
  expect(attachmentInput.safeParse({ type: 'findings', review: 3, n: [1, 2] }).success).toBe(true);
  expect(attachmentInput.safeParse({ type: 'doc', path: 'spec.md' }).success).toBe(true);
  expect(attachmentInput.safeParse({ type: 'notes' }).success).toBe(false);
  expect(attachmentInput.safeParse({ type: 'findings', review: 3, n: [] }).success).toBe(false);
});

test('pairing records how the host launched the agent and never takes a closed homonym', () => {
  const { carnet } = withSession();
  const closed = carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.drop(SESSION, 'cache');
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const paired = carnet.agents.pairSubagent(SESSION, 'host-1', ['cache'], 'rucher:research');
  expect(paired).toMatchObject({ name: 'cache', context: 'cold' });
  expect(paired?.id).not.toBe(closed.id);
  expect(carnet.agents.byId(closed.id)?.hostAgentId).toBeNull();
});

test('merging sessions moves closed agents too and closes open duplicates', () => {
  const { carnet, root } = withSession();
  carnet.sessions.ensure(OTHER, root);
  carnet.agents.start(SESSION, { name: 'shared', task: 'kept', kind: 'plan' });
  const duplicate = carnet.agents.start(OTHER, { name: 'shared', task: 'dup', kind: 'plan' });
  carnet.questions.add(OTHER, 'shared', [{ text: 'Q?', recommendation: 'r' }]);
  const old = carnet.agents.start(OTHER, { name: 'old', task: 't', kind: 'plan' });
  carnet.agents.drop(OTHER, 'old');
  const result = carnet.sessions.merge(OTHER, SESSION);
  expect(result).toMatchObject({ movedAgents: ['old'], closedAgents: ['shared'] });
  expect(carnet.agents.byId(duplicate.id)).toMatchObject({ session: SESSION, status: 'closed' });
  expect(carnet.agents.byId(old.id)?.session).toBe(SESSION);
  expect(carnet.agents.get(SESSION, 'shared')?.task).toBe('kept');
  expect(
    carnet.db
      .prepare('SELECT COUNT(*) AS n FROM agent_questions WHERE agent_id = ?')
      .get(duplicate.id),
  ).toEqual({ n: 1 });
});
