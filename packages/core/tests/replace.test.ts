import { expect, test } from 'vite-plus/test';
import { SESSION, withSession } from './helpers.ts';

test('a replaced agent is renamed wherever an open agent or launch names it', () => {
  const { carnet } = withSession();
  const start = (name: string, more: object = {}) =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'implement', ...more });
  const finish = (name: string) =>
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  const replace = (name: string) =>
    carnet.agents.replace(SESSION, name, {
      name: `${name}-2`,
      harness: 'claude-code',
      model: 'sonnet',
      takeover: { limit: 1 },
    });
  start('cache');
  finish('cache');
  start('past', { kind: 'review', target: 'cache' });
  carnet.agents.drop(SESSION, 'past');
  carnet.agents.drop(SESSION, 'cache');
  start('cache');
  finish('cache');
  start('check', { kind: 'review', target: 'cache' });
  const proposal = carnet.launchProposals.add(SESSION, {
    instruction: 'Review it',
    target: 'cache',
    attachments: [{ type: 'deliverable', agent: 'cache', section: 'report' }],
  });
  start('slow');
  start('waits');
  finish('waits');
  carnet.agents.step(SESSION, { name: 'waits', step: 'later_after', after: 'slow' });

  replace('cache');
  replace('slow');

  const all = carnet.agents.list(SESSION, { includeClosed: true });
  const names = all.map((agent) => agent.name).toSorted();
  expect(names).toEqual(['cache', 'cache', 'cache-2', 'check', 'past', 'slow', 'slow-2', 'waits']);
  expect(carnet.agents.get(SESSION, 'check')?.target).toBe('cache-2');
  expect(all.find((agent) => agent.name === 'past')?.target).toBe('cache');
  expect(carnet.agents.get(SESSION, 'waits')?.laterAfter).toBe('slow-2');
  expect(carnet.launchProposals.require(SESSION, proposal.id).request).toMatchObject({
    target: 'cache-2',
    attachments: [{ agent: 'cache-2' }],
  });
  carnet.agents.drop(SESSION, 'slow-2');
  expect(carnet.agents.get(SESSION, 'waits')?.later).toBe('recalled');
});
