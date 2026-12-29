import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { Carnet, MEMORY_DB, Notices, openDatabase } from '../src/index.ts';
import { moveLead, startLeader } from '../src/orchestrator.ts';
import { pendingList } from '../src/pending.ts';
import { resolvePlan } from '../src/plan-check.ts';
import { SESSION, tempDirectory, testHome, testWorkspace } from './helpers.ts';

function plan(carnet: Carnet, job: number): void {
  const step = {
    id: 's1',
    title: 'alpha',
    kind: 'research',
    brief: { goal: 'g', why: 'w', done: 'd' },
  };
  const block = `\`\`\`yaml\nsteps:\n  - ${JSON.stringify(step)}\n\`\`\`\n`;
  carnet.steps.setPlan(SESSION, job, -job, resolvePlan(carnet, SESSION, block).steps);
}

function served() {
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const carnet = new Carnet(openDatabase(MEMORY_DB), testWorkspace(root), { env: testHome() });
  carnet.sessions.create({
    id: SESSION,
    kind: 'active',
    name: 'cart',
    cwd: root,
    interface: 'rucher',
  });
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const report = join(root, 'r.md');
  writeFileSync(report, '# r\n');
  const start = (name: string, job?: number) =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'research', ...(job ? { job } : {}) });
  const finish = (name: string) =>
    carnet.agents.finish(SESSION, name, { reportPath: report, hasQuestions: false });
  const notices = new Notices();
  // Whether the session runs, as the server reads it.
  const runner = { open: true };
  const list = () =>
    pendingList(carnet, SESSION, [], { forkUnavailable: null, closed: !runner.open });
  const newly = () =>
    notices
      .newly(carnet, carnet.sessions.require(SESSION), list(), runner.open)
      .map(({ body, reason }) => `${body} ${reason}`)
      .sort();
  return { carnet, notices, list, newly, runner, start, finish };
}

test('what waits as a session is first seen is told to nobody, what enters later once', () => {
  const { notices, list, newly, start, finish } = served();
  start('auth');
  start('cart');
  finish('auth');
  notices.baseline(SESSION, list(), true);
  expect(newly()).toEqual([]);

  finish('cart');
  expect(newly()).toEqual(['cart waiting']);
  expect(newly()).toEqual([]);
});

test('an agent put off until another hands in is told as recalled', () => {
  const { carnet, notices, list, newly, start, finish } = served();
  start('slow');
  start('asks');
  finish('asks');
  carnet.agents.later(SESSION, 'asks', 'slow');
  notices.baseline(SESSION, list(), true);

  finish('slow');
  expect(newly()).toEqual(['asks recalled', 'slow waiting']);
  carnet.agents.update(SESSION, 'slow', { status: 'running' });
  expect(newly()).toEqual([]);
  finish('slow');
  expect(newly()).toContain('slow waiting');
});

test('what is left to an owner is told only once it is passed up', () => {
  const { carnet, newly, start, finish } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  newly();
  start('auth', job);
  finish('auth');
  expect(newly()).toEqual([]);

  const { id } = carnet.agents.require(SESSION, 'auth');
  carnet.passedUp.mark(SESSION, `agent:${id}`, { by: 'main', why: 'w' });
  expect(newly()).toEqual(['auth waiting']);
});

test('a held gesture and a stopped job are told once each', () => {
  const { carnet, list, newly } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  plan(carnet, job);
  newly();

  carnet.events.log(SESSION, {
    type: 'gesture_held',
    payload: {
      act: 'launch',
      tool: 'agent_create',
      args: { name: 'next' },
      by: 'session',
      caller: null,
      job: null,
      agents: [],
      subjects: ['next'],
      why: 'w',
      seen: [],
    },
  });
  expect(newly()).toHaveLength(1);
  expect(newly()).toEqual([]);

  carnet.steps.hold(SESSION, job, true);
  expect(list().items.map((item) => item.id)).toContain(`job:${job}`);
  expect(newly()).toHaveLength(1);
  expect(newly()).toEqual([]);
});

test('closing a session tells nothing of what was left to its owner', () => {
  const { carnet, newly, start, finish } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  newly();
  start('auth', job);
  start('cart', job);
  finish('auth');
  finish('cart');
  expect(newly()).toEqual([]);

  for (const _round of [1, 2]) {
    carnet.sessions.detachServer(SESSION);
    expect(newly()).toEqual([]);
    carnet.sessions.attach(SESSION, { kind: 'server' });
    expect(newly()).toEqual([]);
  }
});

test('an owner that died is told of, though its session is closed by then', () => {
  const { carnet, newly, start, finish } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  newly();
  start('auth', job);
  finish('auth');
  newly();

  const { id } = carnet.agents.require(SESSION, 'auth');
  carnet.passedUp.mark(SESSION, `agent:${id}`, { by: 'main', why: 'w' });
  carnet.sessions.detachServer(SESSION);
  expect(newly()).toEqual(['auth waiting']);
});

test('a ready step listed because its session is closing is told to nobody', () => {
  const { carnet, list, newly, runner } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  plan(carnet, job);
  newly();
  carnet.steps.confirm(SESSION, job, ['s1']);
  newly();

  runner.open = false;
  expect(list().items.map((item) => item.id)).toContain(`closed:${job}`);
  expect(newly()).toEqual([]);
  carnet.sessions.detachServer(SESSION);
  expect(newly()).toEqual([]);
});

test('a step that becomes ready in a closed session is told once', () => {
  const { carnet, newly, runner } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  plan(carnet, job);
  newly();
  runner.open = false;
  carnet.sessions.detachServer(SESSION);
  newly();

  carnet.steps.confirm(SESSION, job, ['s1']);
  expect(newly()).toHaveLength(1);
  expect(newly()).toEqual([]);
});

test('a held close stands for the report it would put away', () => {
  const { carnet, list, start, finish } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  start('auth', job);
  finish('auth');
  const { id, reportPath, doneAt } = carnet.agents.require(SESSION, 'auth');
  carnet.passedUp.mark(SESSION, `agent:${id}`, { by: 'main', why: 'w' });
  expect(list().items.map((item) => item.type)).toEqual(['report']);

  carnet.events.log(SESSION, {
    type: 'gesture_held',
    payload: {
      act: 'close',
      tool: 'agent_drop',
      args: { name: 'auth' },
      by: 'session',
      caller: null,
      job,
      agents: [{ id, name: 'auth', doneAt, running: false }],
      subjects: ['auth'],
      why: 'w',
      seen: [],
    },
  });

  expect(list().entries).toHaveLength(1);
  expect(list().items).toMatchObject([
    { what: 'close auth', detail: { type: 'report', agent: 'auth' } },
  ]);
  expect(reportPath).not.toBeNull();
});

test('an orchestrator stopped by hand is listed and calls nobody', () => {
  const { carnet, list, newly } = served();
  const { id: job } = carnet.jobs.open(SESSION, 'Carts');
  plan(carnet, job);
  const lead = startLeader(carnet, SESSION, job);
  newly();

  moveLead(carnet, lead.id, { to: 'stop' });

  expect(list().items.map((item) => item.id)).toContain(`lead:${job}`);
  expect(newly()).toEqual([]);
});
