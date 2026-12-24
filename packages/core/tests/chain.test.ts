import { LaunchSuggestResultSchema } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { SESSION, withSession } from './helpers.ts';

const FORK = { forkUnavailable: null };
const review = { kind: 'review', via: 'spawn', loop: { rounds: 2 } } as const;

test('a then on a kind starts an inline workflow run whose steps are fixed', () => {
  const { carnet } = withSession();
  const first = carnet.agents.create(SESSION, {
    name: 'cart',
    task: 'Add a cart',
    kind: 'implement',
    isolated: '/wt/cart',
    then: [review],
  });
  expect(first.step?.run).toMatchObject({ name: 'implement-review', id: 1 });
  expect(first.step?.run.workflow.steps.map((step) => step.kind)).toEqual(['implement', 'review']);
  expect(carnet.runs.get(1)?.workflow.steps[1]).toMatchObject({
    kind: 'review',
    via: 'spawn',
    loop: { back: 'resume source', rounds: 2 },
  });

  carnet.agents.finish(SESSION, 'cart', { reportPath: '/tmp/cart.md', hasQuestions: false });
  const second = carnet.agents.create(SESSION, {
    name: 'cart-check',
    task: 'Review the cart',
    workflowRun: 1,
    mission: 'Review it',
  });
  expect(second.agent).toMatchObject({ kind: 'review', workflowRun: 1, stepIndex: 1 });
});

test('a then is refused with a run, a from or a workflow, and with a step the kinds cannot chain', () => {
  const { carnet } = withSession();
  const refused = (input: Record<string, unknown>) => {
    try {
      carnet.agents.create(SESSION, {
        name: 'x',
        task: 't',
        isolated: '/wt/x',
        ...input,
      } as never);
    } catch (error) {
      return (error as Error).message;
    }
    return '';
  };
  expect(refused({ kind: 'feature', then: [review] })).toContain('not feature');
  expect(refused({ kind: 'implement', workflowRun: 1, then: [review] })).toContain('workflowRun');
  expect(refused({ kind: 'implement', from: 'plan', then: [review] })).toContain('from');
  expect(refused({ kind: 'implement', then: [{ kind: 'nothing', via: 'spawn' }] })).toContain(
    'no valid kind named nothing',
  );
  expect(
    refused({ kind: 'implement', then: [{ kind: 'review', via: 'promote', loop: {} }] }),
  ).toContain('loop needs via spawn');
});

test('launch.suggest offers chains from the then of the kind and reports a bad then as problems', () => {
  const { carnet } = withSession();
  const suggested = carnet.suggestLaunch(SESSION, { kind: 'implement', task: 't' }, FORK);
  expect(LaunchSuggestResultSchema.safeParse(suggested).success).toBe(true);
  const labels = suggested.chains.map((chain) => chain.label);
  expect(labels).toContain('implement → review');
  expect(labels).toContain('implement → review (loop)');

  const chosen = suggested.chains.find((chain) => chain.label === 'implement → review (loop)')!;
  expect(
    carnet.suggestLaunch(SESSION, { kind: 'implement', task: 't', then: chosen.then }, FORK)
      .problems,
  ).toEqual([]);

  const chained = carnet.suggestLaunch(
    SESSION,
    { kind: 'implement', task: 't', then: chosen.then },
    FORK,
  );
  expect(chained.chains.length).toBeGreaterThan(0);
  expect(chained.thenLabel).toBe('implement → review (loop)');
  expect(suggested.thenLabel).toBeNull();

  const bad = carnet.suggestLaunch(
    SESSION,
    { kind: 'implement', task: 't', then: [{ kind: 'nothing', via: 'spawn' }] },
    FORK,
  );
  expect(bad.problems.join(' ')).toContain('no valid kind named nothing');
  expect(bad.workflow).toBeNull();
});

test('launch.suggest offers no chain on a workflow or a run, which have their steps', () => {
  const { carnet } = withSession();
  expect(carnet.suggestLaunch(SESSION, { kind: 'feature', task: 't' }, FORK)).toMatchObject({
    workflow: 'feature',
    chains: [],
  });
});

test('a chain given with a workflow is refused and not labelled', () => {
  const { carnet } = withSession();
  const refused = carnet.suggestLaunch(
    SESSION,
    { kind: 'feature', task: 't', then: [{ kind: 'review', via: 'spawn' }] },
    FORK,
  );
  expect(refused.problems.join(' ')).toContain('then goes with a kind');
  expect(refused.thenLabel).toBeNull();
});
