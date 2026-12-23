import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { thenContext } from '../src/next-steps.ts';
import { planDiff } from '../src/plan-diff.ts';
import { SESSION, withSession } from './helpers.ts';

test('a plan diff keeps two lines around each change', () => {
  const before = 'a\nb\nc\nd\ne\nf\ng\nh';
  expect(planDiff(before, before)).toBe('');
  expect(planDiff(before, 'a\nb\nc\nD\ne\nf\ng\nh')).toBe(
    '@@ -2,5 +2,5 @@\n b\n c\n-d\n+D\n e\n f',
  );
  expect(planDiff('a', 'a\nb')).toBe('@@ -1,1 +1,2 @@\n a\n+b');
});

// Finished without a hand-in, as before versions were kept.
function oldPlan() {
  const { carnet, root } = withSession();
  const { agent } = carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  writeFileSync(reportPath, '## Plan\n\n1. add a ttl\n\n## Risks\n\nnone\n');
  carnet.agents.finish(SESSION, 'ttl', { reportPath, hasQuestions: false });
  return { carnet, root, agent };
}

test('a plan with no stored version is read from its report, and approval keeps it', () => {
  const { carnet, root, agent } = oldPlan();
  expect(carnet.plans.show(SESSION, 'ttl')).toEqual({
    version: 0,
    author: 'agent',
    content: '## Plan\n\n1. add a ttl',
    frozen: false,
    versions: [],
  });
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    worktree: join(root, 'wt'),
    attachments: [{ type: 'deliverable', agent: 'ttl', section: 'plan' }],
  });
  expect(carnet.plans.latest(agent.id)).toMatchObject({ n: 1, frozenAt: expect.any(String) });
});

test('a session the server does not run refuses an edit, which would reach no agent', () => {
  const { carnet } = oldPlan();
  expect(() =>
    carnet.plans.edit(SESSION, 'ttl', {
      content: 'x',
      base: 0,
      author: 'supervisor',
      atWork: () => false,
    }),
  ).toThrow(expect.objectContaining({ code: 'INTERFACE_MISMATCH' }));
});

test('an interactive session hands in over an edit it could not send', () => {
  const { carnet, agent } = oldPlan();
  carnet.plans.save(agent.id, 'agent', '## Plan\n\n1. add a ttl', 0);
  carnet.plans.save(agent.id, 'supervisor', '## Plan\n\n1. edited', 1);
  const reportPath = carnet.agents.byId(agent.id)!.reportPath!;
  writeFileSync(reportPath, '## Plan\n\n1. redone\n');
  expect(carnet.agents.finishWith(SESSION, 'ttl', { reportPath }).unread).toBeUndefined();
  expect(carnet.plans.latest(agent.id)).toMatchObject({ n: 3, author: 'agent' });
});

test('the next steps count the steps of the edited plan', () => {
  const { carnet, agent } = oldPlan();
  carnet.plans.save(agent.id, 'agent', '## Plan\n\n1. add a ttl', 0);
  carnet.plans.save(agent.id, 'supervisor', '## Plan\n\n1. add a ttl\n2. test it', 1);
  expect(thenContext(carnet, SESSION, carnet.agents.byId(agent.id)!).planSteps).toBe(2);
});
