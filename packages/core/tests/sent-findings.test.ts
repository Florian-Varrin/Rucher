import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { nextAction } from '../src/actions/next.ts';
import { nextOptions } from '../src/next-options.ts';
import { SESSION, withSession } from './helpers.ts';

test('a reviewer whose findings were all sent checks again rather than sends them back', () => {
  const { carnet, root } = withSession();
  const reportPath = join(root, 'r.md');
  writeFileSync(reportPath, '## Done\n\nDone.\n');
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
  carnet.agents.finishWith(SESSION, 'cart', { reportPath });
  carnet.agents.create(SESSION, {
    name: 'check',
    task: 't',
    kind: 'review',
    mission: 'm',
    target: 'cart',
  });
  const review = () =>
    carnet.agents.finishWith(SESSION, 'check', {
      reportPath,
      findings: [{ severity: 'blocking', text: 'no index' }],
    });
  review();
  carnet.findings.decide(SESSION, 'check', [{ n: 1, decision: 'sent' }]);
  carnet.agents.update(SESSION, 'check', { status: 'review', blockedOn: null });
  const options = () => nextOptions(carnet, SESSION, carnet.agents.require(SESSION, 'check'));
  const recommended = () => options().filter((option) => option.recommended);

  expect(recommended()).toMatchObject([{ type: 'back', label: 'Check again' }]);
  expect(options().at(-1)).toMatchObject({ type: 'send-back' });
  const done = nextAction(carnet, SESSION, 'check', { type: 'back', target: 'check' }, undefined, {
    forkUnavailable: null,
  });
  expect(done.done).toBe('check checks it again.');
  expect(carnet.agents.require(SESSION, 'check').status).toBe('running');
  expect(done.contexts).toHaveLength(1);

  // Checked since, with nothing new to say.
  carnet.agents.finishWith(SESSION, 'check', { reportPath });
  expect(recommended()).toMatchObject([{ type: 'close' }]);
});

function reviewed() {
  const { carnet, root } = withSession();
  const reportPath = join(root, 'r.md');
  writeFileSync(reportPath, '## Done\n\nDone.\n');
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
  carnet.agents.finishWith(SESSION, 'cart', { reportPath });
  carnet.agents.create(SESSION, {
    name: 'check',
    task: 't',
    kind: 'review',
    mission: 'm',
    target: 'cart',
  });
  const hand = (name: string, extra: object = {}) =>
    carnet.agents.finishWith(SESSION, name, { reportPath, ...extra });
  hand('check', { findings: [{ severity: 'blocking', text: 'no index' }] });
  const settle = (decision: 'sent' | 'fixed') => {
    carnet.findings.decide(SESSION, 'check', [{ n: 1, decision }]);
    carnet.agents.update(SESSION, 'check', { status: 'review', blockedOn: null });
  };
  const options = () => nextOptions(carnet, SESSION, carnet.agents.require(SESSION, 'check'));
  return { carnet, hand, settle, options };
}

test('findings sent to a target still at work are checked once it has handed in', () => {
  const { carnet, hand, settle, options } = reviewed();
  settle('sent');
  carnet.agents.update(SESSION, 'cart', { status: 'running' });
  expect(options()[0]).toMatchObject({ type: 'later-after', after: 'cart', recommended: true });
  expect(options().filter((option) => option.type === 'later-after')).toHaveLength(1);

  // Checked before the rework was in: it is still to check.
  hand('check');
  hand('cart');
  expect(options()[0]).toMatchObject({ type: 'back', label: 'Check again' });
});

test('with every finding settled and none sent, closing leads', () => {
  const { settle, options } = reviewed();
  settle('fixed');
  expect(options()[0]).toMatchObject({ type: 'close', recommended: true });
  expect(options().at(-1)).toMatchObject({ type: 'send-back' });
});

test('findings kept for the reviewer to fix lead to its promotion, with or without some sent', () => {
  for (const others of [[], ['sent'], ['fixed']] as const) {
    const { carnet, root } = withSession();
    const reportPath = join(root, 'r.md');
    writeFileSync(reportPath, '## Verdict\n\nNeeds rework\n');
    carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
    carnet.agents.finishWith(SESSION, 'cart', { reportPath });
    carnet.agents.create(SESSION, {
      name: 'check',
      task: 't',
      kind: 'review',
      mission: 'm',
      target: 'cart',
    });
    const decisions = ['promoted', ...others].map((decision, index) => ({
      n: index + 1,
      decision: decision as 'promoted' | 'sent' | 'fixed',
    }));
    carnet.agents.finishWith(SESSION, 'check', {
      reportPath,
      findings: decisions.map(({ n }) => ({ severity: 'blocking', text: `finding ${n}` })),
    });
    carnet.findings.decide(SESSION, 'check', decisions);
    carnet.agents.update(SESSION, 'check', { status: 'review', blockedOn: null });
    const options = nextOptions(carnet, SESSION, carnet.agents.require(SESSION, 'check'));
    expect(options.filter((option) => option.recommended)).toMatchObject([
      { type: 'promote', kind: 'implement' },
    ]);
    expect(options.filter((option) => option.type === 'promote')).toHaveLength(1);
  }
});
