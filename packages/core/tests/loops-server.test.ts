import { rucherPaths } from '@rucher/system';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { tempDirectory } from './helpers.ts';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });
}

function serverSession() {
  const root = tempDirectory('loops-server-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const config = rucherPaths(env).config;
  mkdirSync(join(config, 'kinds'), { recursive: true });
  writeFileSync(
    join(config, 'kinds', 'verify.md'),
    '---\nabbr: vf\nmode: fork\naccess: read-only\ntarget: required\nproduces: [report]\nsupervisor: [read]\nthen: [inject, resume source, none]\n---\n\nVerify.\n',
  );
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const carnet = openWorkspaceCarnet(workspace, { env });
  const start = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: start.session.id, root };
}

test('a server sends the target its round back, and wakes the looper once the target is done', () => {
  const { carnet, session, root } = serverSession();
  const report = (name: string, body: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.create(session, {
    name: 'ring',
    task: 't',
    kind: 'implement',
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 2 } }],
    cold: true,
    mission: 'Build the ring.',
  });
  carnet.agents.finishWith(session, 'ring', { reportPath: report('ring', '## Done\n\n- x') });
  carnet.agents.create(session, { name: 'ring-two', task: 't', kind: 'verify', job: 1 });
  carnet.agents.finishWith(session, 'ring-two', {
    reportPath: report('two', '## For the main\n\nNo index.\n'),
  });

  const sent = carnet.agents.step(session, { name: 'ring-two', step: 'sent_back', note: 'Add it' });
  const ring = carnet.agents.require(session, 'ring');
  expect(sent.sentBack).toMatchObject({ target: 'ring', round: { used: 1, rounds: 2 } });
  expect(sent.effects).toEqual([
    {
      type: 'wake',
      agent: ring.id,
      message: expect.stringContaining('No index.'),
      compact: 'implement',
    },
  ]);
  expect(sent.effects[0]).toMatchObject({ message: expect.stringContaining('Add it') });
  expect(ring.status).toBe('running');

  carnet.agents.finishWith(session, 'ring', { reportPath: report('ring', '## Done\n\n- y') });
  const back = carnet.agents.step(session, {
    name: 'ring-two',
    step: 'answered',
    next: 'running',
  });
  const looper = carnet.agents.require(session, 'ring-two');
  expect(back.effects).toEqual([
    { type: 'wake', agent: looper.id, message: expect.stringContaining('`ring` handed in') },
  ]);
});

test('a review resumed for its next round is marked to compact, a verify is not', () => {
  const { carnet, session, root } = serverSession();
  const report = (name: string, body: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.create(session, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    then: [{ kind: 'review', via: 'spawn', loop: { rounds: 2 } }],
    cold: true,
    mission: 'Build the cart.',
  });
  carnet.agents.finishWith(session, 'cart', { reportPath: report('cart', '## Done\n\n- x') });
  carnet.agents.create(session, {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    job: 1,
    cold: true,
    mission: 'Review the cart.',
  });
  carnet.agents.finishWith(session, 'cart-check', {
    reportPath: report('check', '## For the main\n\nNo index.\n'),
    findings: [{ severity: 'blocking', text: 'no index' }],
  });
  carnet.findings.decideAndClose(session, 'cart-check', [{ n: 1, decision: 'sent' }]);
  carnet.agents.finishWith(session, 'cart', { reportPath: report('cart', '## Done\n\n- y') });
  const back = carnet.agents.modify(session, 'cart-check', 'Check again.');
  const review = carnet.agents.require(session, 'cart-check');
  expect(back.effects).toEqual([
    {
      type: 'wake',
      agent: review.id,
      message: expect.stringContaining('Check again.'),
      compact: 'review',
    },
  ]);
});

test('findings sent to an implement mark the wake to compact', () => {
  const { carnet, session, root } = serverSession();
  const report = (name: string, body: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.create(session, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'Build the cart.',
  });
  carnet.agents.finishWith(session, 'cart', { reportPath: report('cart', '## Done\n\n- x') });
  carnet.agents.create(session, {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    target: 'cart',
    cold: true,
    mission: 'Review the cart.',
  });
  carnet.agents.finishWith(session, 'cart-check', {
    reportPath: report('check', '## For the main\n\nNo index.\n'),
    findings: [{ severity: 'blocking', text: 'no index' }],
  });
  const decided = carnet.findings.decideAndClose(session, 'cart-check', [
    { n: 1, decision: 'sent' },
  ]);
  const cart = carnet.agents.require(session, 'cart');
  expect(decided.effects).toEqual([
    {
      type: 'wake',
      agent: cart.id,
      message: expect.stringContaining('no index'),
      compact: 'implement',
    },
    { type: 'close', agent: carnet.agents.require(session, 'cart-check').id },
  ]);
});

test('a review promoted to implement in place is marked to compact with the review brief', () => {
  const { carnet, session, root } = serverSession();
  const report = (name: string, body: string) => {
    const path = join(root, `${name}.md`);
    writeFileSync(path, body);
    return path;
  };
  carnet.agents.create(session, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    cold: true,
    mission: 'Build the cart.',
  });
  carnet.agents.finishWith(session, 'cart', { reportPath: report('cart', '## Done\n\n- x') });
  carnet.agents.create(session, {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    target: 'cart',
    cold: true,
    mission: 'Review the cart.',
  });
  carnet.agents.finishWith(session, 'cart-check', {
    reportPath: report('check', '## For the main\n\nNo index.\n'),
    findings: [{ severity: 'blocking', text: 'no index' }],
  });
  carnet.findings.decideAndClose(session, 'cart-check', [{ n: 1, decision: 'promoted' }]);
  const review = carnet.agents.require(session, 'cart-check');
  const cart = carnet.agents.require(session, 'cart');
  carnet.agents.setHarnessRef(review.id, 'review-ref');
  const promoted = carnet.agents.promoteWith(session, 'cart-check', { kind: 'implement' });
  expect(promoted.effects).toEqual([
    { type: 'close', agent: cart.id },
    {
      type: 'restart',
      agent: promoted.agent.id,
      message: expect.stringContaining('You are now an implement agent'),
      compact: 'review',
    },
  ]);
});
