import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  Carnet,
  MEMORY_DB,
  openDatabase,
  REPORTING_NOTE,
  STOP_NUDGE,
  STOPPED_NOTE,
} from '../src/index.ts';
import { SESSION, tempDirectory, workspaceAt } from './helpers.ts';

function setup() {
  let time = Date.parse('2026-11-01T10:00:00.000Z');
  const clock = {
    now: () => new Date(time),
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
  const root = tempDirectory();
  mkdirSync(join(root, 'api'));
  const workspace = workspaceAt(root, 'g', [join(root, 'api')]);
  const carnet = new Carnet(openDatabase(MEMORY_DB), workspace, { now: clock.now });
  carnet.sessions.upsertFromHook({ session_id: SESSION, cwd: root, source: 'startup' });
  return { carnet, clock };
}

test('pairs subagents with running agents in start order, once', () => {
  const { carnet, clock } = setup();
  for (const name of ['alpha', 'bravo', 'charlie']) {
    carnet.agents.start(SESSION, { name, task: name, kind: 'plan' });
  }
  clock.advance(500);
  expect(carnet.agents.pairSubagent(SESSION, 'id-a')?.name).toBe('alpha');
  expect(carnet.agents.pairSubagent(SESSION, 'id-b')?.name).toBe('bravo');
  expect(carnet.agents.pairSubagent(SESSION, 'id-a')?.name).toBe('alpha');
  expect(carnet.agents.pairSubagent(SESSION, 'id-c')?.name).toBe('charlie');
  expect(carnet.agents.pairSubagent(SESSION, 'id-d')).toBeUndefined();
  expect(carnet.agents.get(SESSION, 'bravo')?.harnessAgentId).toBe('id-b');
});

test('ignores agents started outside the pairing window or not running', () => {
  const { carnet, clock } = setup();
  carnet.agents.start(SESSION, { name: 'old', task: 'old', kind: 'plan' });
  clock.advance(61_000);
  carnet.agents.start(SESSION, { name: 'answered', task: 't', kind: 'plan' });
  carnet.agents.update(SESSION, 'answered', { status: 'answer' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-x')).toBeUndefined();
  carnet.agents.start(SESSION, { name: 'fresh', task: 't', kind: 'plan' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-x')?.name).toBe('fresh');
});

test('a stop without agent_done leaves the agent running, marked as waiting', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'waiting', task: 't', kind: 'plan' });
  carnet.agents.update(SESSION, 'waiting', { status: 'running', note: 'halfway' });
  carnet.agents.pairSubagent(SESSION, 'id-w');
  expect(carnet.agents.stopSubagent(SESSION, 'id-w')).toMatchObject({
    status: 'running',
    note: STOPPED_NOTE,
  });
  expect(carnet.events.read(SESSION).some((event) => event.type === 'finished')).toBe(false);
  const view = carnet.status.view({ session: SESSION }).sessions[0];
  expect(view?.running.map((agent) => agent.name)).toEqual(['waiting']);
});

test('an agent resuming after its background tasks takes its pairing back, with no duplicate', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'waiting', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-w');
  carnet.agents.stopSubagent(SESSION, 'id-w');
  expect(carnet.agents.pairSubagent(SESSION, 'id-w', ['waiting'])).toMatchObject({
    name: 'waiting',
    status: 'running',
    note: null,
  });
  expect(carnet.agents.list(SESSION).map((agent) => agent.name)).toEqual(['waiting']);
  carnet.agents.finish(SESSION, 'waiting', { reportPath: '/r.md', hasQuestions: false });
  expect(carnet.agents.stopSubagent(SESSION, 'id-w')?.status).toBe('review');
});

test('a guarded tool call of a resumed agent clears its waiting mark', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'waiting', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-w');
  carnet.agents.stopSubagent(SESSION, 'id-w');
  expect(carnet.agents.confirmSubagent(SESSION, 'id-w', [])?.note).toBeNull();
  expect(carnet.agents.get(SESSION, 'waiting')?.note).toBeNull();
});

test('a stop publishes a finished agent once and leaves unknown agents alone', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'good', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-g');
  carnet.agents.finish(SESSION, 'good', { reportPath: '/r.md', hasQuestions: false });
  expect(carnet.agents.stopSubagent(SESSION, 'id-g')?.status).toBe('review');
  expect(carnet.agents.stopSubagent(SESSION, 'id-g')).toBeUndefined();
  expect(carnet.agents.stopSubagent(SESSION, 'id-none')).toBeUndefined();
  expect(carnet.agents.get(SESSION, 'good')).toMatchObject({ status: 'review', note: null });
});

function pairedAgent() {
  const context = setup();
  context.carnet.agents.start(SESSION, { name: 'fork', task: 'task', kind: 'plan' });
  context.carnet.agents.pairSubagent(SESSION, 'id-fork');
  context.carnet.agents.finish(SESSION, 'fork', { reportPath: '/r.md', hasQuestions: true });
  return context;
}

function finishedEvents(carnet: Carnet) {
  return carnet.events.read(SESSION, 50).filter((event) => event.type === 'finished');
}

test('agent_done on a paired fork waits for SubagentStop to publish', () => {
  const { carnet } = pairedAgent();
  expect(carnet.agents.get(SESSION, 'fork')).toMatchObject({
    status: 'running',
    note: REPORTING_NOTE,
    pendingStatus: 'answer',
    reportPath: '/r.md',
  });
  expect(finishedEvents(carnet)).toEqual([]);
  carnet.agents.stopSubagent(SESSION, 'id-fork');
  expect(carnet.agents.get(SESSION, 'fork')).toMatchObject({
    status: 'answer',
    note: null,
    pendingStatus: null,
  });
  expect(finishedEvents(carnet).map((event) => event.link)).toEqual(['/r.md']);
});

test('agent_done on an unpaired agent publishes at once', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'solo', task: 'task', kind: 'plan' });
  carnet.agents.finish(SESSION, 'solo', { reportPath: '/s.md', hasQuestions: false });
  expect(carnet.agents.get(SESSION, 'solo')).toMatchObject({ status: 'review', note: null });
  expect(finishedEvents(carnet)).toHaveLength(1);
});

test("main's agent_update publishes the pending outcome first", () => {
  const { carnet } = pairedAgent();
  const updated = carnet.agents.update(SESSION, 'fork', {
    status: 'answer',
    reportPath: '/final.md',
  });
  expect(updated).toMatchObject({ status: 'answer', pendingStatus: null, reportPath: '/final.md' });
  expect(finishedEvents(carnet)).toHaveLength(1);
  carnet.agents.stopSubagent(SESSION, 'id-fork');
  expect(finishedEvents(carnet)).toHaveLength(1);
});

test('a pending outcome stays pending through reads and is published by a sweep after the fallback delay', () => {
  const { carnet, clock } = pairedAgent();
  clock.advance(119_000);
  expect(carnet.agents.sweepOverdue(SESSION)).toEqual([]);
  clock.advance(2_000);
  expect(carnet.agents.list(SESSION).map((agent) => agent.status)).toEqual(['running']);
  expect(finishedEvents(carnet)).toHaveLength(0);
  const id = carnet.agents.require(SESSION, 'fork').id;
  expect(carnet.agents.sweepOverdue()).toEqual([{ id, session: SESSION }]);
  expect(carnet.agents.list(SESSION).map((agent) => agent.status)).toEqual(['answer']);
  expect(finishedEvents(carnet)).toHaveLength(1);
  expect(carnet.agents.sweepOverdue(SESSION)).toEqual([]);
});

test('the status view shows a reporting fork as running with its note', () => {
  const { carnet } = pairedAgent();
  expect(carnet.status.render(carnet.sessions.require(SESSION))).toContain(
    `fork — ${REPORTING_NOTE}`,
  );
});

test('a stop repairs a crosswise start-order pairing by name before acting', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'memory', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'launch', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-launch');
  carnet.agents.pairSubagent(SESSION, 'id-memory');
  expect(carnet.agents.get(SESSION, 'memory')?.harnessAgentId).toBe('id-launch');
  expect(carnet.agents.stopSubagent(SESSION, 'id-memory', ['memory'])).toMatchObject({
    name: 'memory',
    status: 'running',
    note: STOPPED_NOTE,
  });
  expect(carnet.agents.get(SESSION, 'launch')).toMatchObject({
    status: 'running',
    harnessAgentId: 'id-launch',
  });
});

test('a stop publishes the pending outcome of the fork it names', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'memory', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'launch', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-launch');
  carnet.agents.pairSubagent(SESSION, 'id-memory');
  carnet.agents.finish(SESSION, 'memory', { reportPath: '/r/memory.md', hasQuestions: true });
  carnet.agents.stopSubagent(SESSION, 'id-memory', ['memory']);
  expect(carnet.agents.get(SESSION, 'memory')?.status).toBe('answer');
  expect(carnet.agents.get(SESSION, 'launch')?.status).toBe('running');
});

test('names that match no agent keep the start-order pairing', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'paths', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-paths');
  expect(carnet.agents.stopSubagent(SESSION, 'id-paths', ['Fix release paths filter'])?.name).toBe(
    'paths',
  );
});

test('without names the stop uses the start-order pairing', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'solo', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-solo');
  expect(carnet.agents.stopSubagent(SESSION, 'id-solo')?.name).toBe('solo');
});

test('a helper subagent never stands in for an agent, a fork or a Rucher cold agent does', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  carnet.agents.requestLaunch(SESSION, 'cache');
  expect(carnet.agents.pairSubagent(SESSION, 'id-e', [], 'Explore')).toBeUndefined();
  expect(carnet.agents.pairSubagent(SESSION, 'id-g', [], 'general-purpose')).toBeUndefined();
  expect(carnet.agents.pairSubagent(SESSION, 'id-f', [], 'fork')?.name).toBe('cache');
  carnet.agents.start(SESSION, { name: 'check', task: 't', kind: 'review', target: 'main' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-r', [], 'rucher:review')?.name).toBe('check');
});

test('a helper named like an agent still pairs by its name', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-e', ['cache'], 'Explore')?.name).toBe('cache');
});

test('the named fork takes its agent back from a fallback holder, whose stop then leaves it alone', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-side', [], 'fork')?.name).toBe('cache');
  expect(carnet.agents.pairSubagent(SESSION, 'id-real', ['cache'], 'fork')?.name).toBe('cache');
  expect(carnet.agents.byHarnessAgentId(SESSION, 'id-side')).toBeUndefined();
  expect(carnet.agents.stopSubagent(SESSION, 'id-side')).toBeUndefined();
  expect(carnet.agents.get(SESSION, 'cache')).toMatchObject({
    status: 'running',
    harnessAgentId: 'id-real',
  });
});

test('a stop without agent_done keeps the status age and the pin', () => {
  const { carnet, clock } = setup();
  carnet.agents.start(SESSION, { name: 'lost', task: 't', kind: 'plan' });
  carnet.agents.pairSubagent(SESSION, 'id-l');
  carnet.agents.reorderQueue(SESSION, ['lost']);
  clock.advance(60_000);
  const stopped = carnet.agents.stopSubagent(SESSION, 'id-l');
  expect(stopped).toMatchObject({ status: 'running', queueOrder: 1 });
  expect(stopped?.statusSince).toBe('2026-11-01T10:00:00.000Z');
});

test('a closed agent with a pending outcome is never reopened on read', () => {
  const { carnet, clock } = pairedAgent();
  carnet.sessions.drop(SESSION);
  clock.advance(180_000);
  expect(carnet.agents.get(SESSION, 'fork')).toMatchObject({
    status: 'closed',
    pendingStatus: null,
  });
  expect(finishedEvents(carnet)).toHaveLength(0);
});

test('a stop after the fallback published the agent adds its usage to the finished event', () => {
  const { carnet, clock } = pairedAgent();
  clock.advance(180_000);
  carnet.agents.sweepOverdue(SESSION);
  expect(carnet.agents.get(SESSION, 'fork')?.status).toBe('answer');
  const usage = {
    turns: 1,
    input: 1,
    cacheRead: 0,
    cacheCreation: 0,
    output: 2,
    firstContext: 1,
    lastContext: 1,
  };
  carnet.agents.stopSubagent(SESSION, 'id-fork', [], usage);
  expect(finishedEvents(carnet).map((event) => event.payload)).toEqual([{ usage }]);
});

test('a fork paired with a sibling by start order is put back on its own agent by its name', () => {
  const { carnet } = setup();
  carnet.agents.start(SESSION, { name: 'alpha', task: 't', kind: 'implement' });
  carnet.agents.start(SESSION, { name: 'bravo', task: 't', kind: 'implement' });
  expect(carnet.agents.pairSubagent(SESSION, 'id-b')?.name).toBe('alpha');
  expect(carnet.agents.fallbackCandidates(SESSION)).toBe(1);
  expect(carnet.agents.pairSubagent(SESSION, 'id-a')?.name).toBe('bravo');
  expect(carnet.agents.fallbackCandidates(SESSION)).toBe(0);
  expect(carnet.agents.confirmSubagent(SESSION, 'id-b', ['bravo'])?.name).toBe('bravo');
  expect(carnet.agents.get(SESSION, 'alpha')?.harnessAgentId).toBe('id-a');
  expect(carnet.agents.confirmSubagent(SESSION, 'id-b', ['bravo'])?.name).toBe('bravo');
  expect(carnet.agents.confirmSubagent(SESSION, 'id-a', [])?.name).toBe('alpha');
});

test('only a running fork with no declared end is nudged on its stop', () => {
  const { carnet } = setup();
  for (const name of ['working', 'reporting', 'asking']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'plan' });
  }
  carnet.agents.pairSubagent(SESSION, 'id-working');
  carnet.agents.pairSubagent(SESSION, 'id-reporting');
  carnet.agents.pairSubagent(SESSION, 'id-asking');
  carnet.agents.finish(SESSION, 'reporting', { reportPath: '/r.md', hasQuestions: false });
  carnet.agents.update(SESSION, 'asking', { status: 'answer' });
  expect(carnet.agents.nudgeSubagent(SESSION, 'id-working')).toBe(STOP_NUDGE);
  expect(carnet.agents.nudgeSubagent(SESSION, 'id-reporting')).toBeUndefined();
  expect(carnet.agents.nudgeSubagent(SESSION, 'id-asking')).toBeUndefined();
  expect(carnet.agents.nudgeSubagent(SESSION, 'id-unknown')).toBeUndefined();
  const id = carnet.agents.get(SESSION, 'working')!.id;
  expect(carnet.agents.stopNudge(id)).toBe(STOP_NUDGE);
  expect(carnet.agents.stopNudge(carnet.agents.get(SESSION, 'reporting')!.id)).toBeUndefined();
});
