import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';
import type { ApplyEntry } from '@rucher/protocol';
import { applyLine } from '@rucher/render';
import { reply } from '../src/actions/reply.ts';
import type { AgentRuntime } from '../src/agent-runtime.ts';
import {
  gateTool,
  heldGestures,
  outdated,
  passUpUndecided,
  runHeld,
  withdrawHeld,
} from '../src/gestures.ts';
import { applyContext, endedContext, takeMainContext } from '../src/main-context.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { leadWake, sessionOwed, startLeader } from '../src/orchestrator.ts';
import { pendingItems } from '../src/pending.ts';
import { waitingRows } from '../src/status/waiting.ts';
import { setStepAside } from '../src/scheduler.ts';
import { git, makeFixture, mark, SESSION } from './apply-fixture.ts';

const disposals: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
});

function served() {
  const f = makeFixture(['api'], undefined, true);
  disposals.push(() => f.dispose());
  const carnet = f.store.workspace('shop');
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  const report = (name: string) => {
    const path = join(f.root, `${name}.md`);
    writeFileSync(path, '## For the main\n\nDone.\n');
    return path;
  };
  const items = () => pendingItems(carnet, SESSION, []);
  const tool = (name: string) => TOOLS.find((one) => one.name === name)!;
  // As a turn the server woke the session for would make it.
  const woken = (name: string, args: Record<string, unknown>) =>
    gateTool(carnet, SESSION, tool(name), args, undefined, true);
  const research = (name: string) => {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'research', job });
    carnet.agents.finishWith(SESSION, name, { reportPath: report(name) });
    return carnet.agents.require(SESSION, name);
  };
  return { f, carnet, job, report, items, tool, woken, research };
}

// A merge under way makes the repo refuse the apply: the server moves no such block.
async function refused(t: ReturnType<typeof served>) {
  mark(t.f.agent('one', { job: t.job }), 'mod.txt', 3, 'ONE');
  writeFileSync(join(t.f.repo, '.git/MERGE_HEAD'), git(t.f.repo, 'rev-parse', 'HEAD'));
  expect(await t.f.apply('one')).toMatchObject({ state: 'blocked' });
  return t.carnet.agents.require(SESSION, 'one');
}

test('a blocked apply waits for its owner, who is woken for it', async () => {
  const t = served();
  const agent = await refused(t);
  expect(t.items()).toMatchObject([{ type: 'apply', expected: { who: 'owner' } }]);

  const line = t.carnet.mainContext.enqueue(
    SESSION,
    applyContext(agent.id, { name: 'one', state: 'blocked' }),
  );

  expect(sessionOwed(t.carnet, SESSION).map(({ id }) => id)).toContain(line.id);
});

function blockedStep() {
  const t = served();
  t.carnet.jobs.start(SESSION, {
    title: 'Export',
    steps: [
      { id: 's1', title: 'look', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } },
    ],
    handover: { words: 'do it', source: 'message' },
  });
  const job = t.carnet.jobs.list(SESSION).find(({ title }) => title === 'Export')!.id;
  return { ...t, job, block: () => setStepAside(t.carnet, SESSION, job, 's1', 'no range') };
}

test('a blocked step is told to the session that leads the job as waiting on it', () => {
  const t = blockedStep();
  t.block();

  expect(takeMainContext(t.carnet, SESSION, 'message')!.text).toContain(
    'step s1 blocked: no range · waits on you',
  );
});

test('a blocked step is told to the orchestrator as its own, until it passes it up', () => {
  const t = blockedStep();
  const lead = startLeader(t.carnet, SESSION, t.job);
  t.block();

  expect(leadWake(t.carnet, lead)!.text).toContain('· waits on the orchestrator');

  t.carnet.passedUp.mark(SESSION, `step:${t.job}:s1`, { by: 'orchestrator', why: 'yours' });
  expect(leadWake(t.carnet, lead)!.text).toContain('· waits on the human');
});

test('a blocked apply is the user’s when they keep the triage', async () => {
  const t = served();
  t.f.byHand();
  await refused(t);
  expect(t.items()).toMatchObject([{ type: 'apply', expected: { who: 'human' } }]);
});

test('an agent its environment stopped waits for its owner', () => {
  const t = served();
  t.carnet.agents.start(SESSION, { name: 'look', task: 't', kind: 'research', job: t.job });
  t.carnet.agents.finishWith(SESSION, 'look', {
    reportPath: t.report('look'),
    blocked: { on: 'environment', cause: 'port taken', tried: 'twice' },
  });
  expect(t.items()).toMatchObject([{ type: 'blocked', expected: { who: 'owner' } }]);
});

test('applying anyway and taking work back need words or a permission', async () => {
  const t = served();
  t.f.check('false');
  t.f.agent('one', { job: t.job });
  mark(join(t.f.root, 'worktrees', 'one'), 'mod.txt', 3, 'ONE');
  expect(await t.f.apply('one')).toMatchObject({ state: 'blocked' });
  writeFileSync(
    join(t.f.env.RUCHER_HOME!, 'config', 'config.json'),
    JSON.stringify({ autonomy: { gestures: { apply: 'auto' } } }),
  );
  const anyway = { name: 'one', choice: 'apply-anyway' };

  expect(t.woken('unblock', { ...anyway })?.waits).toContain('apply one (anyway)');
  expect(t.woken('unblock', { ...anyway, words: 'apply it anyway' })).toBeUndefined();
});

test('work is taken back with words or a permission only', async () => {
  const t = served();
  mark(t.f.agent('one', { job: t.job }), 'mod.txt', 3, 'ONE');
  expect(await t.f.apply('one')).toMatchObject({ state: 'applied' });
  const back = { agents: ['one'], unapply: true };

  expect(t.woken('agent_apply', { ...back })?.waits).toContain('apply one (take back)');
  expect(t.woken('agent_apply', { ...back, words: 'take it back' })).toBeUndefined();
});

async function heldCommit(
  t: ReturnType<typeof served>,
  tool: string,
  args: (job: number) => Record<string, unknown>,
  // The job's words make the commit its owner's to make.
  handed = true,
) {
  // Only a job with approved steps ends by a call.
  t.carnet.jobs.start(SESSION, {
    title: 'Export',
    steps: [
      { id: 's1', title: 'look', kind: 'research', brief: { goal: 'g', why: 'w', done: 'd' } },
    ],
    // A mission's words are not the session's to rely on.
    handover: { words: 'do it', source: handed ? 'message' : 'mission' },
  });
  const job = t.carnet.jobs.list(SESSION).find(({ title }) => title === 'Export')!.id;
  mark(t.f.agent('one', { job }), 'mod.txt', 3, 'ONE');
  t.carnet.steps.skip(SESSION, job, 's1');
  expect(await t.f.apply('one')).toMatchObject({ state: 'applied' });
  const [before] = t.items();
  expect(before).toMatchObject({ type: 'commit' });
  expect(t.woken(tool, args(job))?.waits).toContain('commit');
  return before!;
}

const rows = (t: ReturnType<typeof served>) =>
  waitingRows(t.carnet, t.carnet.status.session(t.carnet.sessions.require(SESSION)));

for (const [tool, args, handed] of [
  ['agent_commit', () => ({ name: 'one' }), true],
  // Without them the commit already waits on the user.
  ['agent_commit', () => ({ name: 'one' }), false],
  ['job_done', (job: number) => ({ job, summary: 'done', commit: true }), true],
] as const) {
  test(`a held ${tool} is the one item for the commit, and a refusal gives it to the user (words: ${handed})`, async () => {
    const t = served();
    await heldCommit(t, tool, args, handed);
    const [asked, ...others] = t.items();
    expect(asked!.id).toMatch(/^gesture:/);
    expect(others).toEqual([]);
    expect(rows(t)).toHaveLength(1);

    reply(
      t.carnet,
      SESSION,
      { item: asked!.id, option: 'gesture:refuse' },
      { permissions: [], forkUnavailable: null },
    );

    expect(t.items()).toMatchObject([
      { type: 'commit', expected: { who: 'human' }, passedUp: { by: 'main' } },
    ]);
    expect(rows(t)).toHaveLength(1);
  });
}

for (const [tool, args] of [
  ['agent_commit', () => ({ name: 'one' })],
  ['job_done', (job: number) => ({ job, summary: 'done', commit: true })],
] as const) {
  test(`a held ${tool} the user agreed to asks nothing while it is made, and comes back if it fails`, async () => {
    const t = served();
    const before = await heldCommit(t, tool, args);
    const { held } = reply(
      t.carnet,
      SESSION,
      { item: t.items()[0]!.id, option: 'gesture:run' },
      { permissions: [], forkUnavailable: null },
    );
    let fail!: (error: Error) => void;
    const made = new Promise<never>((_resolve, reject) => (fail = reject));
    const run = runHeld(t.carnet, SESSION, held!, {
      commit: () => made,
      endJob: () => made,
    } as unknown as AgentRuntime);

    expect(t.items()).toEqual([]);
    expect(rows(t)).toEqual([]);

    fail(new Error('the hook refuses'));
    await expect(run).rejects.toThrow('the hook refuses');
    expect(t.items()).toMatchObject([{ id: before.id, type: 'commit' }]);
  });
}

test('a held commit that lapses gives the changes back to their owner', async () => {
  const t = served();
  const before = await heldCommit(t, 'agent_commit', () => ({ name: 'one' }));

  withdrawHeld(t.carnet, SESSION, heldGestures(t.carnet, SESSION)[0]!);

  expect(t.items()).toEqual([before]);
});

test('a skip that could only fail is asked of nobody', () => {
  const t = served();
  expect(() => t.woken('unblock', { job: t.job, step: 's9', choice: 'skip' })).toThrow(
    'no step s9',
  );
  expect(heldGestures(t.carnet, SESSION)).toEqual([]);
});

test('a held choice on an apply is withdrawn once the apply moves', async () => {
  const t = served();
  await refused(t);
  t.woken('unblock', { name: 'one', choice: 'retry' });
  const [held] = heldGestures(t.carnet, SESSION);
  expect(outdated(t.carnet, SESSION, held!)).toBe(false);

  await t.f.engine.resolve(SESSION, { agent: 'one', choice: 'cancel' });

  expect(outdated(t.carnet, SESSION, held!)).toBe(true);
});

test('taking work back by name leaves an earlier agent of that name alone', async () => {
  const t = served();
  mark(t.f.agent('one', { job: t.job }), 'mod.txt', 3, 'ONE');
  expect(await t.f.apply('one')).toMatchObject({ state: 'applied' });
  t.carnet.agents.drop(SESSION, 'one', 'done');
  const again = t.carnet.agents.start(SESSION, { name: 'one', task: 't', kind: 'research' });

  await expect(t.f.engine.unapply(SESSION, 'one', undefined, again.id)).rejects.toThrow(
    'no such apply',
  );
  expect(() => t.woken('agent_apply', { agents: ['one'], unapply: true })).toThrow(
    'no applied changes',
  );
});

test('a closed agent’s work is settled in the user’s turn only', async () => {
  const t = served();
  await refused(t);
  t.carnet.agents.drop(SESSION, 'one', 'done');
  const cancel = { name: 'one', choice: 'cancel' };

  expect(() => t.woken('unblock', { ...cancel })).toThrow('only the user');
  expect(gateTool(t.carnet, SESSION, t.tool('unblock'), { ...cancel }, undefined)).toBeUndefined();
});

test('a blocked apply is told as its owner’s to choose', () => {
  const entry = { agent: 'one', state: 'blocked', blocked: [], repos: [] } as unknown as ApplyEntry;
  expect(applyLine(entry, { choices: ['retry', 'cancel'], settler: 'owner' })).toContain(
    'with unblock: retry, cancel',
  );
});

test('a job a person stopped stays theirs', () => {
  const t = served();
  const resume = () =>
    t.tool('unblock').run(t.carnet, SESSION, { job: t.job, choice: 'resume' }, undefined);
  t.carnet.steps.hold(SESSION, t.job, true, 'orchestrator');
  // A person stopping it again takes it over, not the other way round.
  t.carnet.steps.hold(SESSION, t.job, true);
  t.carnet.steps.hold(SESSION, t.job, true, 'orchestrator');
  expect(resume).toThrow('only they let it go on');

  t.carnet.steps.hold(SESSION, t.job, false);
  t.carnet.steps.hold(SESSION, t.job, true, 'orchestrator');

  expect(resume().text).toContain('goes on');
  expect(t.carnet.steps.holding(SESSION, t.job)).toBeUndefined();
});

test.each([
  ['closed', false],
  ['left to the user while at work', true],
])('a report read and left with nothing to decide is %s', (_, busy) => {
  const t = served();
  const agent = t.research('look');
  const given = new Map([['look', new Date(Date.now() + 1000).toISOString()]]);

  const effects = passUpUndecided(
    t.carnet,
    SESSION,
    t.items(),
    given,
    'session',
    false,
    () => busy,
  );

  expect(effects).toEqual(busy ? [] : [{ type: 'close', agent: agent.id }]);
  expect(t.carnet.agents.require(SESSION, 'look').status === 'closed').toBe(!busy);
  expect(t.items().map((item) => item.expected?.who)).toEqual(busy ? ['human'] : []);
});

test('a read report is closed, unless a gesture on its agent waits for the user', () => {
  const t = served();
  t.research('look');
  t.research('kept');
  expect(t.woken('agent_drop', { name: 'kept' })?.waits).toContain('close kept');
  const read = new Date(Date.now() + 1000).toISOString();
  const given = new Map([
    ['look', read],
    ['kept', read],
  ]);

  passUpUndecided(t.carnet, SESSION, t.items(), given, 'session', false, () => false);

  expect(t.carnet.agents.require(SESSION, 'look').status).toBe('closed');
  expect(t.carnet.agents.require(SESSION, 'kept').status).not.toBe('closed');
});

// Handed in, its apply queued for the server.
function applying(t: ReturnType<typeof served>, job?: number) {
  mark(t.f.agent('one', job === undefined ? {} : { job }), 'mod.txt', 3, 'ONE');
  t.carnet.agents.finish(SESSION, 'one', { reportPath: t.report('one'), hasQuestions: false });
  t.carnet.agents.update(SESSION, 'one', { status: 'apply' });
  const agent = t.carnet.agents.require(SESSION, 'one');
  const [entry] = t.carnet.applies.enqueue([{ agentId: agent.id, repos: [t.f.repo] }]);
  const line = t.carnet.mainContext.enqueue(SESSION, endedContext(t.carnet, agent));
  // A refused repo leaves the apply to judge.
  const refuse = () => {
    t.carnet.applies.lock({ repos: [t.f.repo], operation: 'apply', applyId: entry!.id });
    t.carnet.applies.move(entry!.id, 'blocked', {
      blocked: [{ repo: t.f.repo, cause: 'target', files: [], lines: [] }],
    });
  };
  return { line, refuse };
}

test('a hand-in the server applies wakes no orchestrator until there is something to judge', () => {
  const t = served();
  const lead = startLeader(t.carnet, SESSION, t.job);
  const { refuse } = applying(t, t.job);

  expect(leadWake(t.carnet, lead)).toBeUndefined();
  refuse();
  expect(leadWake(t.carnet, lead)!.text).toContain('agent one ');
});

test('the session is not woken for a hand-in the server applies, until it is left to it', () => {
  const t = served();
  const { line, refuse } = applying(t);

  expect(sessionOwed(t.carnet, SESSION)).toEqual([]);
  refuse();
  expect(sessionOwed(t.carnet, SESSION).map(({ id }) => id)).toEqual([line.id]);
});
