import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliverInput } from '@rucher/protocol';
import { agentLogLines } from '@rucher/render';
import { expect, test } from 'vite-plus/test';
import {
  type Carnet,
  createWorkspace,
  openWorkspaceCarnet,
  prepareServerNew,
} from '../src/index.ts';
import { answerQuestionsText, summarizeReport } from '../src/kinds.ts';
import { nextOptions } from '../src/next-options.ts';
import { nextSteps } from '../src/next-steps.ts';
import { pendingItems } from '../src/pending.ts';
import { makeClock, SESSION, tempDirectory, withSession } from './helpers.ts';

const HOST = { forkUnavailable: null };
const WHOLE_PLAN = 'Implement the whole plan with one agent';
const QUESTION = { text: 'Which store?', recommendation: 'Redis (Recommended)', alternatives: [] };
const OTHER_QUESTION = { text: 'Which lifetime?', recommendation: 'One day', alternatives: [] };

type Mode = 'interactive' | 'server';
const MODES: readonly Mode[] = ['interactive', 'server'];
// A server session sends a differing answer back by itself, so nothing is left to offer.
const TERMINAL: readonly Mode[] = ['interactive'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initRepo(path: string): void {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q', '-b', 'main');
  writeFileSync(join(path, 'a.txt'), 'a\n');
  git(path, 'add', 'a.txt');
  git(path, 'commit', '-q', '-m', 'init');
}

function open(mode: Mode): { carnet: Carnet; session: string; root: string; repo: string } {
  if (mode === 'interactive') {
    const { carnet, root } = withSession();
    const repo = join(root, 'api');
    initRepo(repo);
    return { carnet, session: SESSION, root, repo };
  }
  const root = tempDirectory('changed-answers-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop-api');
  initRepo(repo);
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env, now: makeClock() });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, root, repo };
}

function setup(
  mode: Mode,
  input: {
    kind?: string;
    deliver?: DeliverInput;
    change?: boolean;
    then?: Parameters<Carnet['agents']['create']>[1]['then'];
  } = {},
) {
  const { carnet, session, root, repo } = open(mode);
  const worktree = join(root, 'worktrees', 'cart');
  git(repo, 'worktree', 'add', '-q', '-b', 'rucher/cart', worktree);
  const { change = true, ...fields } = input;
  carnet.agents.create(session, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: worktree,
    baseCommit: git(repo, 'rev-parse', 'HEAD'),
    ...fields,
  });
  if (change) writeFileSync(join(worktree, 'a.txt'), 'b\n');
  const reportPath = join(root, 'cart.md');
  const done = (extra: { questions?: (typeof QUESTION)[] } = {}) => {
    writeFileSync(reportPath, '## Done\n\n- The cart.\n');
    carnet.agents.finishWith(session, 'cart', {
      reportPath,
      ...(fields.kind === 'free' ? { produced: ['changes'] } : {}),
      ...extra,
    });
  };
  const agent = () => carnet.agents.require(session, 'cart');
  const options = () => nextOptions(carnet, session, agent());
  const types = () => options().map((item) => item.type);
  const answer = (...answers: string[]) =>
    answerQuestionsText(
      carnet,
      session,
      'cart',
      answers.map((text, index) => ({ n: index + 1, answer: text })),
    );
  const action = () => carnet.status.agent(agent()).action;
  const next = () => nextSteps(carnet, session, agent()) ?? '';
  return { carnet, session, done, agent, options, types, answer, action, next };
}

test.each(MODES)('%s: an answer that keeps the recommendation leaves Apply first', (mode) => {
  const { done, options, answer, action, next } = setup(mode);
  done({ questions: [QUESTION, OTHER_QUESTION] });
  expect(answer('  redis ', 'ONE DAY (recommended) ')).not.toContain('resume');
  expect(options()[0]).toMatchObject({ type: 'apply', recommended: true });
  expect(options().map((item) => item.type)).not.toContain('resume');
  expect(action()).toBe('apply');
  expect(next()).not.toContain('**Resume');
});

test.each(TERMINAL)('%s: another answer leads with Resume, Apply right below', (mode) => {
  const { carnet, session, done, agent, options, types, answer, action, next } = setup(mode);
  done({ questions: [QUESTION, OTHER_QUESTION] });
  expect(answer('Redis', 'keep it a week')).toContain(
    'resume cart with the answers before applying it',
  );
  expect(agent().status).toBe('apply');
  expect(action()).toBe('resume');
  expect(types().slice(0, 2)).toEqual(['resume', 'apply']);
  expect(options()[0]).toMatchObject({ label: 'Resume with the answers', recommended: true });
  const text = next();
  expect(text.indexOf('- **Resume (Recommended):**')).toBeGreaterThan(-1);
  expect(text.indexOf('- **Apply:**')).toBeGreaterThan(text.indexOf('- **Resume'));
  expect(text.indexOf('- **Apply:**')).toBeLessThan(text.indexOf('- **Close'));
  expect(text.match(/\(Recommended\)/g)).toHaveLength(1);
  expect(text).toContain(mode === 'server' ? '`agent_modify`' : '`SendMessage`');
  expect(summarizeReport(carnet, session, 'cart').options?.[0]?.type).toBe('resume');

  const result = carnet.agents.next(session, 'cart', { type: 'resume' }, undefined, HOST);
  expect(agent().status).toBe('running');
  expect(action()).toBe('running');
  expect(result.contexts).toHaveLength(1);
  if (mode === 'server') {
    expect(result.effects).toEqual([
      expect.objectContaining({
        type: 'wake',
        message: expect.stringContaining('2. keep it a week'),
      }),
    ]);
  }

  done();
  expect(options()[0]).toMatchObject({ type: 'apply', recommended: true });
  expect(types()).not.toContain('resume');
  expect(action()).toBe('apply');
});

test.each(MODES)('%s: a question left for later changes nothing', (mode) => {
  const { done, options, types, answer } = setup(mode);
  done({ questions: [QUESTION, OTHER_QUESTION] });
  expect(answer('memory', 'later')).not.toContain('resume');
  expect(options()[0]).toMatchObject({ type: 'answer', recommended: true });
  expect(types()).not.toContain('resume');
});

test.each(TERMINAL)('%s: a recommended next step does not push Apply down', (mode) => {
  const { carnet, session, agent, types, next, answer } = setup(mode);
  const reportPath = join(tempDirectory(), 'cart.md');
  writeFileSync(reportPath, '## Done\n\nx\n');
  carnet.agents.finishWith(session, 'cart', {
    reportPath,
    questions: [QUESTION],
    recommendedThen: { then: 'spawn review', reason: 'risky' },
  });
  answer('memory');
  expect(agent().status).toBe('apply');
  expect(types().slice(0, 3)).toEqual(['resume', 'apply', 'spawn']);
  const text = next();
  expect(text.indexOf('- **Apply:**')).toBeLessThan(text.indexOf('- **Close'));
});

test.each(TERMINAL)('%s: on its own branch, the commit stays right below Resume', (mode) => {
  const { done, options, answer, next } = setup(mode, {
    deliver: { level: 'commit', target: 'own' },
  });
  done({ questions: [QUESTION] });
  answer('memory');
  expect(options()[0]).toMatchObject({ type: 'resume', recommended: true });
  const text = next();
  expect(text.indexOf('- **Commit on its branch:**')).toBeGreaterThan(
    text.indexOf('- **Resume (Recommended):**'),
  );
  expect(text.indexOf('- **Commit on its branch:**')).toBeLessThan(text.indexOf('- **Close'));
});

test('another kind with a change to apply keeps Apply first', () => {
  const { done, options, types, answer } = setup('interactive', { kind: 'free' });
  done({ questions: [QUESTION] });
  answer('memory');
  expect(options()[0]).toMatchObject({ type: 'apply', recommended: true });
  expect(types()).not.toContain('resume');
});

test.each(MODES)('%s: with nothing to apply, Resume leads whatever the answer', (mode) => {
  const { done, types, answer } = setup(mode, { change: false });
  done({ questions: [QUESTION] });
  expect(answer('Redis')).not.toContain('resume cart');
  expect(types()[0]).toBe('resume');
  expect(types()).not.toContain('apply');
});

function handInAsking(carnet: Carnet, session: string): void {
  const reportPath = join(tempDirectory(), 'cart.md');
  writeFileSync(reportPath, '## Done\n\nx\n');
  carnet.agents.finishWith(session, 'cart', { reportPath, questions: [QUESTION] });
}

test.each(TERMINAL)('%s: a chain keeps its next step right below Resume', (mode) => {
  const { carnet, session, types, next, answer } = setup(mode, {
    then: [{ kind: 'review', via: 'spawn' }],
  });
  handInAsking(carnet, session);
  answer('memory');
  expect(types().slice(0, 3)).toEqual(['resume', 'spawn', 'apply']);
  const [first, ...others] = next().split("Alternatives, off the job's chain");
  expect(first).toMatch(/- \*\*Resume \(Recommended\):\*\*.*\n- \*\*Spawn review:\*\* the job/);
  expect(first).not.toContain('**Apply:**');
  expect(others.join()).toContain('**Apply:**');
});

test.each(TERMINAL)('%s: on a loop, Back stays below Resume, not recommended', (mode) => {
  const { carnet, session, done, types, next, answer } = setup(mode, {
    then: [{ kind: 'review', via: 'spawn', loop: {} }],
  });
  done();
  carnet.agents.create(session, {
    name: 'chk',
    task: 't',
    kind: 'review',
    mission: 'm',
    target: 'cart',
  });
  const report = join(tempDirectory(), 'chk.md');
  writeFileSync(report, '## Verdict\n\nOne gap.\n');
  carnet.agents.finishWith(session, 'chk', {
    reportPath: report,
    findings: [{ severity: 'blocking', text: 'expiry never set' }],
  });
  carnet.findings.decideAndClose(session, 'chk', [{ n: 1, decision: 'sent' }]);
  handInAsking(carnet, session);
  answer('memory');
  expect(types().slice(0, 2)).toEqual(['resume', 'back']);
  const text = next();
  expect(text.match(/\(Recommended\)/g)).toHaveLength(1);
  expect(text).toMatch(/- \*\*Resume \(Recommended\):\*\*.*\n- \*\*Back to chk/);
});

test.each(TERMINAL)('%s: a committed pull request no longer waits on the answers', (mode) => {
  const { carnet, session, done, agent, options, answer, action } = setup(mode, {
    deliver: { level: 'pr', target: 'own' },
  });
  done({ questions: [QUESTION] });
  answer('memory');
  expect(action()).toBe('resume');
  carnet.agents.step(session, { name: 'cart', step: 'committed', commit: 'abc' });
  expect(action()).toBe('pr');
  expect(carnet.status.agent(agent()).gesture).not.toBe('resume');
  expect(options().map((item) => item.type)).not.toContain('resume');
});

test.each(TERMINAL)('%s: a worktree kept as is reads resume too', (mode) => {
  const { done, options, answer, action } = setup(mode, { deliver: 'isolated' });
  done({ questions: [QUESTION] });
  answer('memory');
  expect(action()).toBe('resume');
  expect(options()[0]).toMatchObject({ type: 'resume' });
});

test.each(TERMINAL)('%s: the waiting item and the journal say there are answers', (mode) => {
  const { carnet, session, done, agent, answer } = setup(mode);
  done({ questions: [QUESTION] });
  const before = carnet.status.agent(agent());
  answer('memory');
  if (mode === 'server') {
    expect(pendingItems(carnet, session, [])[0]!.title).toBe('cart has answers to work on');
  }
  expect(agentLogLines([before], [carnet.status.agent(agent())])[0]!.text).toContain(
    'has answers to work on',
  );
});

function planned(mode: Mode, plan: string) {
  const { carnet, session, root } = open(mode);
  carnet.agents.create(session, { name: 'design', task: 't', kind: 'plan' });
  const reportPath = join(root, 'design.md');
  writeFileSync(reportPath, `## Plan\n\n${plan}\n`);
  carnet.agents.finishWith(session, 'design', { reportPath });
  const agent = carnet.agents.require(session, 'design');
  return {
    label: nextOptions(carnet, session, agent).find((item) => item.type === 'promote')?.label,
    // Only a server session offers a promotion on the waiting list.
    pending: pendingItems(carnet, session, [])[0]!.options.find(
      (option) => option.id === 'next:promote:implement',
    )?.label,
    text: nextSteps(carnet, session, agent) ?? '',
  };
}

test.each(MODES)('%s: a plan of several steps says one agent takes all of it', (mode) => {
  const { label, pending, text } = planned(mode, '### Cache\n\n### Expiry');
  expect(label).toBe(WHOLE_PLAN);
  expect(pending).toBe(mode === 'server' ? WHOLE_PLAN : undefined);
  expect(text).toContain(`- **${WHOLE_PLAN}`);
  expect(text).not.toContain('Implement next');
});

test.each(MODES)('%s: a plan of one step keeps its usual promotion', (mode) => {
  const { label, pending, text } = planned(mode, '### Cache');
  expect(label).toBe('Implement next');
  expect(pending).toBe(mode === 'server' ? 'Approve and launch' : undefined);
  expect(text).toContain('**Implement next (Recommended):**');
});

test.each(TERMINAL)('%s: a text given with Resume follows the answers', (mode) => {
  const { carnet, session, done, answer } = setup(mode);
  done({ questions: [QUESTION] });
  answer('memory');
  const result = carnet.agents.next(session, 'cart', { type: 'resume' }, ' and log it ', HOST);
  expect(JSON.stringify([result.effects, result.contexts])).toMatch(/1\. memory.*and log it/);
});

test.each(MODES)('%s: a text given with Resume reaches a blocked agent', (mode) => {
  const { carnet, session, agent } = setup(mode);
  carnet.agents.finishWith(session, 'cart', {
    reportPath: join(tempDirectory('blocked-'), 'cart.md'),
    blocked: { on: 'environment', cause: 'port taken', tried: 'another port' },
  });
  expect(agent().status).toBe('blocked');
  const result = carnet.agents.next(session, 'cart', { type: 'resume' }, 'use 5180', HOST);
  expect(agent().status).toBe('running');
  expect(JSON.stringify([result.effects, result.contexts])).toContain('use 5180');
});

test.each(MODES)('%s: an agent sent back with a text leaves the Main line', (mode) => {
  const { carnet, session, done } = setup(mode);
  done();
  carnet.table.set(session, { text: 'cart to discuss' });
  carnet.agents.modify(session, 'cart', 'one more case');
  expect(carnet.table.get(session)).toBeFalsy();
});

test('server: an answer that differs sends the agent back with it', () => {
  const { done, agent, answer, carnet, session } = setup('server');
  done({ questions: [QUESTION, OTHER_QUESTION] });
  expect(answer('Redis', 'keep it a week')).toContain('cart back to work');
  expect(agent().status).toBe('running');
  expect(pendingItems(carnet, session, [])).toEqual([]);
});

test('server: an answer that confirms leaves the agent to apply', () => {
  const { done, agent, carnet, session } = setup('server');
  done({ questions: [QUESTION] });
  const result = carnet.agents.answer(session, 'cart', [{ n: 1, answer: 'redis' }]);
  expect(result.effects).toEqual([]);
  expect(agent().status).toBe('apply');
});

test('server: an agent already back at work gets the answer and keeps its status', () => {
  const { done, agent, carnet, session } = setup('server');
  done({ questions: [QUESTION, OTHER_QUESTION] });
  carnet.agents.modify(session, 'cart', 'one more case');
  for (const n of [1, 2]) {
    const result = carnet.agents.answer(session, 'cart', [{ n, answer: 'memory' }]);
    expect(result.effects).toEqual([
      expect.objectContaining({
        type: 'wake',
        message: expect.stringContaining(`${n}. memory`),
      }),
    ]);
    expect(agent().status).toBe('running');
  }
});
