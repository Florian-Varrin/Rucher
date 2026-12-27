import { expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { pendingItems } from '../src/pending.ts';
import { tempDirectory } from './helpers.ts';

function queued() {
  const root = tempDirectory('under-way-');
  const env = { RUCHER_HOME: `${root}/rucher`, CLAUDE_CONFIG_DIR: `${root}/claude` };
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [] }), { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;
  const { id } = carnet.agents.start(session, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolatedSpace: `${root}/wt`,
  });
  carnet.agents.finish(session, 'cart', { reportPath: 'r.md', hasQuestions: false });
  carnet.agents.update(session, 'cart', { status: 'apply' });
  const [entry] = carnet.applies.enqueue([{ agentId: id, repos: [root] }]);
  const seen = () => {
    const row = carnet.sessions.require(session);
    const view = carnet.status.session(row);
    return {
      waiting: view.waiting.length,
      count: view.waitingCount,
      activity: view.activity,
      action: view.agents[0]!.action,
    };
  };
  return { carnet, repo: root, apply: entry!.id, seen };
}

const under = { waiting: 0, count: 0, activity: 'running', action: 'being applied' };
const back = { waiting: 1, count: 1, activity: 'waiting', action: 'apply' };

test('an apply queued or running waits on nobody, until it fails or is refused', () => {
  const { carnet, repo, apply, seen } = queued();
  expect(seen()).toEqual(under);
  carnet.applies.lock({ repos: [repo], operation: 'apply', applyId: apply });
  expect(seen()).toEqual(under);
  carnet.applies.move(apply, 'blocked', {
    blocked: [{ repo, cause: 'conflict', files: ['a'], lines: [] }],
  });
  expect(seen()).toEqual(back);
});

test('an apply cancelled, or left by a server that died, waits on the user again', () => {
  const cancelled = queued();
  cancelled.carnet.applies.move(cancelled.apply, 'cancelled');
  expect(cancelled.seen()).toEqual(back);

  const left = queued();
  left.carnet.serverGone = true;
  expect(left.seen()).toEqual(back);
});

test('an apply behind the failed check of a namesake in another session waits on nobody else', () => {
  const { carnet, repo, apply } = queued();
  carnet.applies.lock({ repos: [repo], operation: 'apply', applyId: apply });
  carnet.applies.release([repo]);
  carnet.applies.move(apply, 'blocked', {
    blocked: [{ repo, cause: 'check', files: [], lines: [] }],
  });
  const other = prepareServerNew(carnet, {
    kind: 'active',
    name: 'other',
    harness: 'claude-code',
    env: carnet.env,
  }).session.id;
  const { id } = carnet.agents.start(other, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolatedSpace: `${repo}/wt2`,
  });
  carnet.agents.finish(other, 'cart', { reportPath: 'r.md', hasQuestions: false });
  carnet.agents.update(other, 'cart', { status: 'apply' });
  carnet.applies.enqueue([{ agentId: id, repos: [repo] }]);

  const view = carnet.status.session(carnet.sessions.require(other));
  expect(view.waiting.map((agent) => agent.action)).toEqual(['apply']);
  expect(pendingItems(carnet, other, [])).toHaveLength(1);
});

test('an apply of a repo left locked waits on the user, saying why', () => {
  const { carnet, repo, seen } = queued();
  carnet.applies.lock({ repos: [repo], operation: 'commit' });
  expect(seen()).toEqual(under);
  carnet.applies.leave([repo]);
  expect(seen()).toEqual({ ...back, action: 'apply: repo left locked' });
  const [session] = carnet.sessions.list({});
  const [item] = pendingItems(carnet, session!.id, []);
  expect(item!.note).toContain(`${repo} was left locked by a commit that did not end`);
  expect(carnet.applies.locks()).toMatchObject([{ providerData: null, left: true }]);
});
