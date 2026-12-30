import { expect, test } from 'vite-plus/test';
import {
  agentApplies,
  applyLocks,
  applyProviderData,
  applyRepo,
  applyStatus,
  enqueueApplies,
  markApplyWriting,
  moveApply,
  nextApply,
  recordApplyRepo,
  releaseApplyLocks,
  rewriteRunDirectory,
  takeApplyLock,
  updateAgent,
} from '../src/index.ts';
import { addAgent, addSession, databaseAt, testContext } from './jobs-helpers.ts';

const API = '/shop-api';
const WEB = '/shop-web';

function setup() {
  const db = databaseAt();
  addSession(db, 's1');
  const ctx = testContext(db);
  const agent = (name: string) => addAgent(db, 's1', name, { status: 'apply' });
  const queue = (name: string, repos: string[]) =>
    enqueueApplies(ctx, [{ agentId: agent(name), repos }])[0]!;
  return { db, ctx, agent, queue };
}

const start = (ctx: ReturnType<typeof testContext>, id: number, repos: string[]) =>
  takeApplyLock(ctx, { repos, operation: 'apply', applyId: id });

test('a lock takes every repo or none', () => {
  const { ctx, queue } = setup();
  const both = queue('both', [API, WEB]);
  const web = queue('web', [WEB]);
  expect(start(ctx, web.id, [WEB])).toBe(true);

  expect(start(ctx, both.id, [API, WEB])).toBe(false);

  expect(applyLocks(ctx).map((lock) => lock.repo)).toEqual([WEB]);
  expect(applyStatus(ctx).find((repo) => repo.repo === API)!.queue[0]!.state).toBe('queued');
});

const block = (cause: 'conflict' | 'check' | 'target', repo = API) => ({
  repo,
  cause,
  files: [],
  lines: [`${cause} in ${repo}`],
});
const conflict = { blocked: [block('conflict')] };
const failed = { blocked: [block('check')] };

/** A list of two on the repo, and another session's apply queued after it. */
function twoRequests() {
  const { db, ctx, agent } = setup();
  addSession(db, 's2');
  const [first, second] = enqueueApplies(ctx, [
    { agentId: agent('first'), repos: [API] },
    { agentId: agent('second'), repos: [WEB] },
  ]);
  const other = enqueueApplies(ctx, [
    { agentId: addAgent(db, 's2', 'other', { status: 'apply' }), repos: [API] },
  ])[0]!;
  start(ctx, first!.id, [API]);
  return { db, ctx, first: first!, second: second!, other };
}

test('a conflict or a send back holds the rest of its list, not another request', () => {
  const { ctx, first, second, other } = twoRequests();
  expect([second.request, other.request]).toEqual([first.request, first.request + 1]);

  expect(moveApply(ctx, first.id, 'blocked', conflict)).toMatchObject({
    state: 'blocked',
    blocked: [{ cause: 'conflict' }],
  });
  expect(applyLocks(ctx)).toEqual([]);
  expect(nextApply(ctx)!.id).toBe(other.id);
  moveApply(ctx, first.id, 'sent-back');
  expect(nextApply(ctx)!.id).toBe(other.id);

  expect(moveApply(ctx, first.id, 'queued').blocked).toBeUndefined();
  expect(nextApply(ctx)!.id).toBe(first.id);
  moveApply(ctx, other.id, 'cancelled');
  start(ctx, first.id, [API]);
  moveApply(ctx, first.id, 'applied');
  expect(nextApply(ctx)!.id).toBe(second.id);
});

test.each(['sent-back', 'cancelled'] as const)(
  'a failed check holds the whole repo until %s',
  (choice) => {
    const { ctx, first, other } = twoRequests();
    moveApply(ctx, first.id, 'blocked', failed);

    expect(nextApply(ctx)).toBeUndefined();
    expect(start(ctx, other.id, [API])).toBe(false);
    expect(takeApplyLock(ctx, { repos: [API], operation: 'unapply', applyId: first.id })).toBe(
      true,
    );
    moveApply(ctx, first.id, choice);

    expect(start(ctx, other.id, [API])).toBe(true);
  },
);

test.each([conflict, failed])(
  'only a refusal of the repo can be tried again as it is',
  (blocked) => {
    const { ctx, first } = twoRequests();
    moveApply(ctx, first.id, 'blocked', blocked);
    expect(() => moveApply(ctx, first.id, 'queued')).toThrow('cannot become queued');
  },
);

test('a failed check holds its repo even once its agent is closed', () => {
  const { db, ctx, first } = twoRequests();
  moveApply(ctx, first.id, 'blocked', failed);
  db.exec("UPDATE agents SET status = 'closed' WHERE name = 'first'");

  expect(nextApply(ctx)).toBeUndefined();
  expect(applyStatus(ctx)[0]!.queue.map((entry) => entry.agent)).toEqual(['first', 'other']);
});

test('the stack keeps the order of the applies and what each one recorded', () => {
  const { ctx, queue } = setup();
  const first = queue('first', [API]);
  const second = queue('second', [API]);
  start(ctx, first.id, [API]);
  markApplyWriting(ctx, API, { before: 'x' });
  expect(applyStatus(ctx)[0]!.lock).toMatchObject({ writing: true, apply: first.id });
  expect(applyLocks(ctx)[0]!.providerData).toEqual({ before: 'x' });
  recordApplyRepo(ctx, first.id, API, { providerData: { before: 'x' } });
  recordApplyRepo(ctx, first.id, API, { files: ['a.ts'] });
  moveApply(ctx, first.id, 'applied');
  start(ctx, second.id, [API]);
  moveApply(ctx, second.id, 'blocked', failed);
  moveApply(ctx, second.id, 'applied', { flags: ['check-failed'] });

  const [repo] = applyStatus(ctx);
  expect(repo).toMatchObject({ lock: null, queue: [] });
  expect(repo!.stack.map((entry) => [entry.agent, entry.flags])).toEqual([
    ['first', undefined],
    ['second', ['check-failed']],
  ]);
  expect(repo!.stack[0]!.repos).toEqual([{ repo: API, files: ['a.ts'] }]);
  expect(applyProviderData(ctx, first.id, API)).toEqual({ before: 'x' });

  moveApply(ctx, first.id, 'committed');
  moveApply(ctx, second.id, 'unapplied');
  expect(applyStatus(ctx)).toEqual([]);
});

test('an agent waits once, and a refused list queues nothing', () => {
  const { ctx, agent, queue } = setup();
  const first = queue('first', [API]);
  const other = agent('other');
  const waiting = () => applyStatus(ctx)[0]!.queue.length;

  expect(() =>
    enqueueApplies(ctx, [
      { agentId: other, repos: [API] },
      { agentId: other, repos: [API] },
    ]),
  ).toThrowError(expect.objectContaining({ code: 'APPLY_PENDING' }));
  expect(waiting()).toBe(1);
  expect(() => moveApply(ctx, first.id, 'committed')).toThrowError(
    expect.objectContaining({ code: 'APPLY_STATE' }),
  );
});

test('a closed agent holds nothing, and other workspaces show only in a shared repo', () => {
  const { db, ctx, queue } = setup();
  queue('gone', [API]);
  const next = queue('next', [API]);
  db.exec("UPDATE agents SET status = 'closed' WHERE name = 'gone'");

  expect(nextApply(ctx)!.id).toBe(next.id);
  expect(applyStatus(ctx)[0]!.queue.map((entry) => entry.agent)).toEqual(['next']);
  expect(applyStatus({ ...ctx, workspace: 'other' })).toEqual([]);
});

test('releasing a commit lock frees the repo', () => {
  const { db, ctx, queue } = setup();
  const first = queue('first', [API]);
  expect(takeApplyLock(ctx, { repos: [API], operation: 'commit' })).toBe(true);
  expect(nextApply(ctx)).toBeUndefined();

  releaseApplyLocks(ctx, [API]);

  expect(nextApply(ctx)!.id).toBe(first.id);
  db.exec('DELETE FROM agents');
  expect(agentApplies(ctx, 1)).toEqual([]);
});

test('a repo that refuses holds only its list, and retry applies it', () => {
  const { ctx, first, second, other } = twoRequests();
  moveApply(ctx, first.id, 'blocked', { blocked: [block('target')] });

  for (const to of ['sent-back', 'applied'] as const) {
    expect(() => moveApply(ctx, first.id, to)).toThrowError(
      expect.objectContaining({ code: 'APPLY_STATE' }),
    );
  }
  expect(() => start(ctx, first.id, [API])).toThrowError(
    expect.objectContaining({ code: 'APPLY_STATE' }),
  );
  expect(nextApply(ctx)!.id).toBe(other.id);

  moveApply(ctx, first.id, 'queued');
  expect(nextApply(ctx)!.id).toBe(first.id);
  expect(start(ctx, first.id, [API])).toBe(true);
  expect(moveApply(ctx, first.id, 'applied').state).toBe('applied');
  expect(nextApply(ctx)!.id).toBe(second.id);
});

test('an agent back at work keeps its place and holds only its list until it hands in', () => {
  const { ctx, queue } = setup();
  const first = queue('first', [API]);
  const next = queue('next', [API]);

  updateAgent(ctx, 's1', 'first', { status: 'running' });
  expect(nextApply(ctx)!.id).toBe(next.id);

  updateAgent(ctx, 's1', 'first', { status: 'apply' });
  expect(nextApply(ctx)!.id).toBe(first.id);
});

test('a sent back apply is queued again on the repos it now touches', () => {
  const { ctx, queue } = setup();
  const first = queue('first', [API]);
  start(ctx, first.id, [API]);
  recordApplyRepo(ctx, first.id, API, { files: ['a.ts'], providerData: { before: 'x' } });
  moveApply(ctx, first.id, 'blocked', conflict);
  moveApply(ctx, first.id, 'sent-back');

  const again = moveApply(ctx, first.id, 'queued', { repos: [API, WEB] });

  expect(again.repos).toEqual([
    { repo: API, files: [] },
    { repo: WEB, files: [] },
  ]);
  expect(applyProviderData(ctx, first.id, API)).toBeUndefined();
  expect(() => moveApply(ctx, first.id, 'cancelled', { repos: [API] })).toThrowError(
    expect.objectContaining({ code: 'APPLY_STATE' }),
  );
  expect(again.state).toBe('queued');
});

test('an apply keeps every block and every flag', () => {
  const { ctx, queue } = setup();
  const first = queue('first', [API, WEB]);
  start(ctx, first.id, [API, WEB]);
  const both = [block('conflict'), block('conflict', WEB)];
  expect(moveApply(ctx, first.id, 'blocked', { blocked: both }).blocked).toEqual(both);

  start(ctx, first.id, [API, WEB]);
  expect(applyRepo(ctx, API).queue[0]!.blocked).toBeUndefined();
  moveApply(ctx, first.id, 'blocked', { ...failed, flags: ['conflicts'] });
  const kept = moveApply(ctx, first.id, 'applied', { flags: ['check-failed'] });

  expect(kept.flags).toEqual(['conflicts', 'check-failed']);
});

test('an apply being written shows even once its agent is closed', () => {
  const { db, ctx, queue } = setup();
  const first = queue('first', [API]);
  start(ctx, first.id, [API]);
  markApplyWriting(ctx, API, {});

  db.exec("UPDATE agents SET status = 'closed'");

  expect(applyStatus(ctx)).toMatchObject([
    { lock: { writing: true }, queue: [{ agent: 'first', state: 'applying' }] },
  ]);
});

test('a repo left with nothing still has its empty view', () => {
  const { ctx, queue } = setup();
  const first = queue('first', [API]);
  moveApply(ctx, first.id, 'cancelled');

  expect(applyStatus(ctx)).toEqual([]);
  expect(applyRepo(ctx, API)).toEqual({ repo: API, lock: null, queue: [], stack: [] });
});

test('a moved run directory takes the repos inside it along', () => {
  const { db, ctx, queue } = setup();
  queue('first', ['/run/shop/integration', API]);
  takeApplyLock(ctx, { repos: ['/run/shop/integration'], operation: 'commit' });

  rewriteRunDirectory(db, '/run/shop', '/run/store');

  expect(applyStatus(ctx).map((repo) => [repo.repo, repo.lock !== null])).toEqual([
    ['/run/store/integration', true],
    [API, false],
  ]);
});
