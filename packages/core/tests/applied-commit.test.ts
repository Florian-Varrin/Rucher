import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { askedCommit, dueCommits, takeHandovers } from '../src/applied-commit.ts';
import type { AgentRuntime, ApplyEngine } from '../src/index.ts';
import { gateTool, passUpUndecided, requireApplied } from '../src/gestures.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { passUpItems } from '../src/orchestrator.ts';
import { pendingItems } from '../src/pending.ts';
import { givePermission, withdrawPermission } from '../src/permissions.ts';
import { type Fixture, git, makeFixture, put, SESSION } from './apply-fixture.ts';

// Real repos and processes: slow beside the other suites.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

// Sees the checkout, as a type check does: refuses while `one`'s work is in it and not committed.
const NEEDS_ONE =
  'if [ -e one.txt ] && ! git cat-file -e :one.txt; then echo one missing >&2; exit 1; fi';

function hook(repo: string, script: string): void {
  const path = join(repo, '.git/hooks/pre-commit');
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

/** Two orchestrator-led jobs in one checkout, each with one agent applied. */
async function twoJobs({ allow = true } = {}) {
  const f = makeFixture(['api'], undefined, true);
  fixtures.push(f);
  const carnet = f.store.workspace('shop');
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const made = [];
  for (const name of ['one', 'two']) {
    const job = carnet.jobs.open(SESSION, `Job ${name}`).id;
    const lead = carnet.jobs.startOrchestrator(SESSION, {
      name: `lead-${name}`,
      job,
      task: 'lead',
    });
    carnet.jobs.handToOrchestrator(SESSION, job);
    let permission: number | undefined;
    if (allow) {
      const words = `Commit each agent of ${name} when applying.`;
      const { id } = carnet.queue.enqueue(SESSION, { kind: 'message', text: words });
      carnet.queue.move(id, 'read');
      permission = givePermission(carnet, SESSION, { words, acts: ['commit'], job }).id;
    }
    put(f.integrated(name, { job }), `${name}.txt`, `${name}\n`);
    expect(await f.apply(name)).toMatchObject({ state: 'applied' });
    made.push({ job, lead, permission });
  }
  const agent = (name: string) => carnet.agents.get(SESSION, name)!;
  const ids = (name: string) =>
    carnet.applies
      .ofAgent(agent(name).id)
      .filter(({ state }) => state === 'applied')
      .map(({ id }) => id);
  const commit = (name: string, engine: ApplyEngine = f.engine) =>
    engine.commit(SESSION, { ids: ids(name), waits: { permitted: allow } });
  const items = () => pendingItems(carnet, SESSION, []).filter((item) => item.type === 'commit');
  const forHuman = () =>
    items()
      .filter((item) => item.expected?.who === 'human')
      .map((item) => item.agent);
  const log = () => git(f.repo, 'log', '--format=%s').trim().split('\n');
  return { f, carnet, one: made[0]!, two: made[1]!, agent, ids, commit, items, forHuman, log };
}

test("a commit refused over another job's applied work is made once that one is committed", async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);

  expect(await t.commit('two')).toMatchObject({ done: false, behind: ['one'] });
  expect(t.forHuman()).toEqual([]);
  // Passed up by its lead meanwhile, it is still nobody's.
  passUpItems(t.carnet, t.two.lead, 'two', 'the hook refuses');
  expect(t.forHuman()).toEqual([]);
  expect(await t.f.engine.retryAsked()).toEqual([]);

  expect(await t.commit('one')).toMatchObject({ done: true });
  expect(t.forHuman()).toEqual([]);
  expect(await t.f.engine.retryAsked()).toMatchObject([{ result: { done: true } }]);
  expect(t.log()).toEqual(['two work', 'one work', 'base']);
  expect(t.items()).toEqual([]);
});

test('a waiting commit survives a restart, and goes when the other work is taken back', async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);
  await t.commit('two');
  await t.f.engine.stop();

  const engine = t.f.newEngine();
  await engine.recover();
  expect(await engine.retryAsked()).toEqual([]);
  expect(await engine.unapply(SESSION, 'one')).toMatchObject({ done: true });
  expect(await engine.retryAsked()).toMatchObject([{ result: { done: true } }]);
  expect(t.log()).toEqual(['two work', 'base']);
});

test('a permission cancelled while a commit waits leaves it to the human', async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);
  await t.commit('two');
  withdrawPermission(t.carnet, SESSION, t.two.permission!);

  expect(t.forHuman()).toEqual(['two']);
  await t.commit('one');
  expect(dueCommits(t.carnet)).toEqual([]);
  expect(await t.f.engine.retryAsked()).toEqual([]);
  expect(t.log()).toEqual(['one work', 'base']);
});

test('a real refusal goes to the lead, then the session, then the human', async () => {
  const t = await twoJobs();
  expect(await t.commit('one')).toMatchObject({ done: true });
  hook(t.f.repo, 'echo not today >&2; exit 1');

  const refused = await t.commit('two');
  expect(refused).toMatchObject({ done: false });
  expect(refused).not.toHaveProperty('behind');
  expect(t.forHuman()).toEqual([]);

  expect(passUpItems(t.carnet, t.two.lead, 'two', 'the hook refuses')).toEqual({
    passed: 0,
    toSession: 1,
  });
  expect(t.forHuman()).toEqual([]);
  expect(takeHandovers(t.carnet, SESSION)).toMatchObject([{ agent: 'two', from: 'lead-two' }]);
  expect(takeHandovers(t.carnet, SESSION)).toEqual([]);

  // The session's turn ends and leaves it.
  const given = new Map([['two', new Date(Date.now() + 1000).toISOString()]]);
  passUpUndecided(t.carnet, SESSION, t.items(), given, 'session');
  expect(t.forHuman()).toEqual(['two']);
});

test('two commits refused by each other do not wait on each other', async () => {
  const t = await twoJobs();
  hook(t.f.repo, 'exit 1');
  expect(await t.commit('two')).toMatchObject({ behind: ['one'] });
  const second = await t.commit('one');
  expect(second).toMatchObject({ done: false });
  expect(second).not.toHaveProperty('behind');
  expect(askedCommit(t.carnet, t.ids('one')[0]!)?.behind).toBeUndefined();
});

test('without a permission or words, a commit waits for the human as before', async () => {
  const t = await twoJobs({ allow: false });
  const tool = TOOLS.find((entry) => entry.name === 'agent_commit')!;
  const held = gateTool(t.carnet, SESSION, tool, { name: 'one' }, t.one.lead.id, true);
  expect(held?.waits).toBeDefined();
  // The held commit asks for the first one already.
  expect(t.forHuman()).toEqual(['two']);
  const asked = pendingItems(t.carnet, SESSION, []).filter(({ id }) => id.startsWith('gesture:'));
  expect(asked).toMatchObject([{ title: expect.stringContaining('one') }]);
});

test('one commit holds every apply of an agent, and a later hand-in makes another', async () => {
  const t = await twoJobs();
  const space = t.agent('one').isolatedSpace!;
  const again = async (file: string) => {
    t.carnet.agents.update(SESSION, 'one', { status: 'running' });
    put(space, file, 'more\n');
    expect(await t.f.apply('one')).toMatchObject({ state: 'applied' });
  };

  await again('more.txt');
  expect(t.ids('one')).toHaveLength(2);
  // Committed by the human while at work, which leaves it open.
  t.carnet.agents.update(SESSION, 'one', { status: 'running' });
  expect(await t.f.engine.commit(SESSION, { ids: t.ids('one') })).toMatchObject({ done: true });
  expect(t.log()).toEqual(['one work', 'base']);

  await again('last.txt');
  expect(await t.commit('one')).toMatchObject({ done: true });
  expect(t.log()).toEqual(['one work', 'one work', 'base']);
});

test('the words of a permission do not outlive its cancel', async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);
  const tool = TOOLS.find((entry) => entry.name === 'agent_commit')!;
  const args: Record<string, unknown> = {
    name: 'two',
    words: 'Commit each agent of two when applying.',
  };
  expect(gateTool(t.carnet, SESSION, tool, args, t.two.lead.id, true)).toBeUndefined();
  expect(args.permitted).toBe(true);
  await t.commit('two');
  withdrawPermission(t.carnet, SESSION, t.two.permission!);

  await t.commit('one');
  expect(await t.f.engine.retryAsked()).toEqual([]);
  expect(t.log()).toEqual(['one work', 'base']);
});

test.each(['dropped', 'running', 'sent back and handed in again'])(
  'a waiting commit of an agent %s is forgotten',
  async (how) => {
    const t = await twoJobs();
    hook(t.f.repo, NEEDS_ONE);
    await t.commit('two');
    if (how === 'dropped') t.carnet.agents.drop(SESSION, 'two', 'given up');
    else {
      t.carnet.agents.update(SESSION, 'two', { status: 'running' });
      expect(() => requireApplied(t.carnet, SESSION, 'two')).toThrow('not waiting for a commit');
      if (how !== 'running') {
        // A hand-in is told apart by its time.
        for (const from = Date.now(); Date.now() < from + 3;);
        const reportPath = t.agent('two').reportPath!;
        t.carnet.agents.finish(SESSION, 'two', { reportPath, hasQuestions: false });
        t.carnet.agents.update(SESSION, 'two', { status: 'test' });
      }
    }

    await t.commit('one');
    expect(await t.f.engine.retryAsked()).toEqual([]);
    expect(t.log()).toEqual(['one work', 'base']);
  },
);

test('a commit of work set to run again while its check runs is not written', async () => {
  const t = await twoJobs();
  const ids = t.ids('two');
  await expect(
    t.f.engine.commit(SESSION, {
      ids,
      waits: { permitted: true },
      beforeCommit: () => t.carnet.agents.update(SESSION, 'two', { status: 'running' }),
    }),
  ).rejects.toThrow('not waiting for a commit');
  expect(t.log()).toEqual(['base']);
});

test('a commit refused again after a handover is handed over again', async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);
  passUpItems(t.carnet, t.two.lead, 'two', 'the hook refuses');
  expect(takeHandovers(t.carnet, SESSION)).toHaveLength(1);

  await t.commit('two');
  await t.commit('one');
  hook(t.f.repo, 'exit 1');
  expect(await t.f.engine.retryAsked()).toMatchObject([{ refused: expect.any(String) }]);
  passUpItems(t.carnet, t.two.lead, 'two', 'still refused');
  expect(takeHandovers(t.carnet, SESSION)).toMatchObject([{ why: 'still refused' }]);
});

test('a commit that waits only for a dropped agent is the human\u2019s', async () => {
  const t = await twoJobs();
  hook(t.f.repo, NEEDS_ONE);
  await t.commit('two');
  t.carnet.agents.drop(SESSION, 'one', 'given up');

  expect(t.items().find((item) => item.agent === 'two')?.expected).toEqual({
    who: 'human',
    why: 'commit or take back the work of one first',
  });
});

test('a commit allowed by words alone goes to the session, which can make it with them', async () => {
  const t = await twoJobs({ allow: false });
  expect(await t.commit('one')).toMatchObject({ done: true });
  hook(t.f.repo, 'echo not today >&2; exit 1');
  const tool = TOOLS.find((entry) => entry.name === 'agent_commit')!;
  const words = 'commit it';
  const gate = (caller?: number) =>
    gateTool(t.carnet, SESSION, tool, { name: 'two', words }, caller, true);
  expect(gate(t.two.lead.id)).toBeUndefined();
  await t.f.engine.commit(SESSION, { ids: t.ids('two'), waits: { permitted: false, words } });
  expect(t.forHuman()).toEqual([]);

  expect(passUpItems(t.carnet, t.two.lead, 'two', 'the hook refuses')).toEqual({
    passed: 0,
    toSession: 1,
  });
  expect(takeHandovers(t.carnet, SESSION)).toMatchObject([{ agent: 'two', words }]);
  expect(t.forHuman()).toEqual([]);
  expect(gate()).toBeUndefined();
});

test('words quoted beside a permission are not handed over with the commit', async () => {
  const t = await twoJobs();
  expect(await t.commit('one')).toMatchObject({ done: true });
  hook(t.f.repo, 'echo not today >&2; exit 1');
  const tool = TOOLS.find((entry) => entry.name === 'agent_commit')!;
  const args: Record<string, unknown> = { name: 'two', words: 'commit it' };
  expect(gateTool(t.carnet, SESSION, tool, args, t.two.lead.id, true)).toBeUndefined();
  let waits: Parameters<ApplyEngine['commit']>[1];
  const runtime = {
    commit: async (_session: string, _agent: string, asked: object) => {
      waits = { ids: t.ids('two'), waits: asked as { permitted: boolean } };
      return { text: '' };
    },
  } as unknown as AgentRuntime;
  await tool.run(t.carnet, SESSION, args, undefined, runtime).pending;
  await t.f.engine.commit(SESSION, waits!);

  passUpItems(t.carnet, t.two.lead, 'two', 'the hook refuses');
  const [handed] = takeHandovers(t.carnet, SESSION);
  expect(handed?.words).toBeUndefined();
  withdrawPermission(t.carnet, SESSION, t.two.permission!);
  expect(gateTool(t.carnet, SESSION, tool, { name: 'two' }, undefined, true)?.waits).toBeDefined();
});
