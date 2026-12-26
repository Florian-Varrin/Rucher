import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliverInput } from '@rucher/protocol';
import { NOTHING_TO_APPLY, renderReportSummary } from '@rucher/render';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { Carnet, FinishWithInput } from '../src/index.ts';
import { summarizeReport } from '../src/kinds.ts';
import { nextOptions } from '../src/next-options.ts';
import { SESSION, withSession } from './helpers.ts';

let carnet: Carnet;
let root: string;
let worktree: string;
let base: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

beforeEach(() => {
  ({ carnet, root } = withSession());
  const repo = join(root, 'api');
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'init');
  base = git(repo, 'rev-parse', 'HEAD');
  worktree = join(root, 'worktrees', 'cart');
  git(repo, 'worktree', 'add', '-q', '-b', 'rucher/cart', worktree);
});

function start(
  input: { kind?: string; baseCommit?: string | undefined; deliver?: DeliverInput } = {},
): void {
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    baseCommit: base,
    ...input,
  });
}

function done(input: Partial<FinishWithInput> = {}) {
  const reportPath = join(root, 'cart-scratch.md');
  writeFileSync(reportPath, '## For the main\n\nFine.\n\n## Done\n\n- Looked at the cart.\n');
  return carnet.agents.finishWith(SESSION, 'cart', { reportPath, ...input });
}

const agent = () => carnet.agents.require(SESSION, 'cart');
const options = () => nextOptions(carnet, SESSION, agent());
const types = () => options().map((item) => item.type);
const summary = () => summarizeReport(carnet, SESSION, 'cart');

function expectCloses(): void {
  expect(agent().status).toBe('review');
  expect(carnet.status.agent(agent()).action).toBe('close');
  expect(options()[0]).toMatchObject({ type: 'close', recommended: true });
  expect(types()).not.toContain('apply');
  expect(summary().changes?.nothingToApply).toBe(NOTHING_TO_APPLY);
}

function expectApplies(): void {
  expect(agent().status).toBe('apply');
  expect(options()[0]).toMatchObject({ type: 'apply', recommended: true });
  expect(summary().changes?.nothingToApply).toBeUndefined();
}

test('an agent ending with an untouched worktree recommends Close, without Apply', () => {
  start();
  done();
  expectCloses();
  expect(types()).toEqual(['close', 'spawn', 'later']);
  const text = renderReportSummary(summary());
  expect(text).toContain(NOTHING_TO_APPLY);
  expect(text).toContain('- **Close (Recommended):**');
  expect(text).not.toContain('**Apply');
});

test('an uncommitted change, an untracked file or a commit is something to apply', () => {
  start();
  writeFileSync(join(worktree, 'a.txt'), 'b\n');
  done();
  expectApplies();

  git(worktree, 'checkout', '-q', 'a.txt');
  carnet.agents.modify(SESSION, 'cart', 'Again.');
  writeFileSync(join(worktree, 'b.txt'), 'b\n');
  done();
  expectApplies();

  carnet.agents.modify(SESSION, 'cart', 'Commit it.');
  git(worktree, 'add', 'b.txt');
  git(worktree, 'commit', '-q', '-m', 'b');
  done();
  expectApplies();
});

test('each new end after a Modify checks the worktree again', () => {
  start();
  writeFileSync(join(worktree, 'a.txt'), 'b\n');
  done();
  expectApplies();
  carnet.agents.modify(SESSION, 'cart', 'Undo it.');
  git(worktree, 'checkout', '-q', 'a.txt');
  done();
  expectCloses();
  carnet.agents.modify(SESSION, 'cart', 'Do it after all.');
  writeFileSync(join(worktree, 'a.txt'), 'c\n');
  done();
  expectApplies();
});

test('questions come first, then Resume with the answers, Close staying offered', () => {
  start();
  done({ questions: [{ text: 'Which store?', recommendation: 'Redis', alternatives: [] }] });
  expect(agent().status).toBe('answer');
  expect(options()[0]).toMatchObject({ type: 'answer', recommended: true });
  expect(types()).not.toContain('apply');
  carnet.agents.answer(SESSION, 'cart', [{ n: 1, answer: 'Redis' }]);
  expect(options()[0]).toMatchObject({ type: 'resume', recommended: true });
  expect(types()).toContain('close');
  expect(types()).not.toContain('apply');
  expect(carnet.status.agent(agent())).toMatchObject({ action: 'resume', gesture: 'resume' });
  const text = renderReportSummary(summary());
  expect(text).toContain('- **Resume (Recommended):**');
  expect(text).toContain('- **Close:**');

  carnet.agents.next(SESSION, 'cart', { type: 'resume' }, undefined, { forkUnavailable: null });
  expect(agent().status).toBe('running');
  done();
  expectCloses();
});

test('a recommended step does not take the lead from Resume', () => {
  start();
  done({
    questions: [{ text: 'Which store?', recommendation: 'Redis', alternatives: [] }],
    recommendedThen: { then: 'spawn review', reason: 'risky' },
  });
  carnet.agents.answer(SESSION, 'cart', [{ n: 1, answer: 'Redis' }]);
  expect(options()[0]).toMatchObject({ type: 'resume', recommended: true });
  expect(renderReportSummary(summary()).match(/\(Recommended\)/g)).toHaveLength(1);
});

test('answered questions with a change in the worktree still lead to Apply', () => {
  start();
  writeFileSync(join(worktree, 'a.txt'), 'b\n');
  done({ questions: [{ text: 'Which store?', recommendation: 'Redis', alternatives: [] }] });
  carnet.agents.answer(SESSION, 'cart', [{ n: 1, answer: 'Redis' }]);
  expectApplies();
});

test('Close wins over a recommended step, and a recommended apply is ignored', () => {
  start();
  const result = done({ recommendedThen: { then: 'apply', reason: 'ready' } });
  expect(result.ignored).toContain('recommended apply ignored');
  expectCloses();
  carnet.agents.modify(SESSION, 'cart', 'Again.');
  done({ recommendedThen: { then: 'spawn review', reason: 'risky' } });
  expectCloses();
});

test('Close leads in a chain too', () => {
  start({ kind: 'implement' });
  carnet.agents.drop(SESSION, 'cart');
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    baseCommit: base,
    then: [{ kind: 'review', via: 'spawn' }],
  });
  done();
  expectCloses();
  expect(types()).toContain('spawn');
});

test('without a recorded base, the main checkout tells whether there are commits', () => {
  start({ baseCommit: undefined });
  done();
  expectCloses();
});

test('its own branch with nothing on it is not offered for a commit', () => {
  start({ deliver: { level: 'pr', target: 'own' } });
  done();
  expectCloses();
  expect(renderReportSummary(summary())).not.toContain('Commit on its branch');
});

test('a free agent with a report to read still injects it, without Apply', () => {
  start({ kind: 'free' });
  done({ produced: ['report', 'changes'] });
  expect(agent().status).toBe('review');
  expect(options()[0]).toMatchObject({ type: 'inject', recommended: true });
  expect(types()).not.toContain('apply');
  expect(summary().changes?.nothingToApply).toBe(NOTHING_TO_APPLY);
});

test('a worktree kept as is, an unreadable one or none ends as before', () => {
  start({ deliver: 'isolated' });
  done();
  expect(carnet.status.agent(agent()).action).toBe('keep');
  expect(agent().nothingToApply).toBe(false);
  carnet.agents.drop(SESSION, 'cart');

  start({ baseCommit: 'nowhere' });
  done();
  expectApplies();
});
