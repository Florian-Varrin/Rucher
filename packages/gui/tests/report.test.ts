import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type ReportSummaryData } from '@rucher/protocol';
import agentReport from '@rucher/protocol/fixtures/agent.report.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';
import { markdownBlocks } from '../src/report/markdown.ts';
import { injectedLine, type NextOption, nextOptions, spawnPreset } from '../src/report/next.ts';

const FIXTURE = agentReport.response.result.summary as ReportSummaryData;

function summary(patch: Partial<ReportSummaryData> = {}, agent = {}): ReportSummaryData {
  return { ...FIXTURE, ...patch, agent: { ...FIXTURE.agent, ...agent } };
}

const labels = (data: ReportSummaryData) =>
  nextOptions(data).map((option) => `${option.label}${option.recommended ? ' *' : ''}`);

test('open questions lead, then the then steps, Close and Later', () => {
  expect(labels(summary())).toEqual(['Answer the questions *', 'Implement next', 'Close', 'Later']);
  expect(labels(summary({ questions: { open: 0, total: 2 } }))).toEqual([
    'Implement next *',
    'Close',
    'Later',
  ]);
});

test('each then step gives its gesture, the recommended one first', () => {
  const research = summary(
    { questions: undefined, then: ['inject', 'promote plan', 'resume source', 'none'] },
    { status: 'review', target: 'cache-impl' },
  );
  expect(labels(research)).toEqual([
    'Inject *',
    'Inject and summarize',
    'Plan next',
    'Send back to cache-impl',
    'Close',
    'Later',
  ]);
  expect(nextOptions(research).find((option) => option.type === 'send-back')?.target).toBe(
    'cache-impl',
  );
});

test("a workflow run's spawn step takes its run; another spawn only its kind", () => {
  const step = {
    run: { id: 4, name: 'feature', status: 'running', steps: [{ kind: 'implement' }] },
    index: 0,
    current: true,
    transition: 'spawn review',
  };
  const options = nextOptions(
    summary({ questions: undefined, step, then: ['spawn review', 'spawn plan'] }),
  );
  expect(options.slice(0, 2)).toMatchObject([
    { type: 'spawn', kind: 'review', workflowRun: 4, recommended: true },
    { type: 'spawn', kind: 'plan', recommended: false },
  ]);
  expect(options[1]!.workflowRun).toBeUndefined();
});

test('a spawn opens the launch proposal on the step kind, on the worktree it has', () => {
  const option: NextOption = {
    type: 'spawn',
    label: 'Spawn review',
    recommended: true,
    kind: 'review',
  };
  expect(
    spawnPreset({ ...option, workflowRun: 4 }, { name: 'cache-impl', sandbox: '/wt' }),
  ).toEqual({
    pick: 'review',
    workflowRun: 4,
    target: 'cache-impl',
    task: '',
    spawn: true,
  });
  expect(spawnPreset(option, { name: 'cache-plan', sandbox: null })).toEqual({
    pick: 'review',
    workflowRun: null,
    target: null,
    task: '',
    spawn: true,
  });
});

test('blocked, apply, test and triage offer their own gesture first', () => {
  const blocked = summary({ questions: undefined, then: undefined }, { status: 'blocked' });
  expect(labels(blocked)).toEqual(['Resume *', 'Close', 'Later']);
  const apply = summary({ questions: undefined, then: undefined }, { status: 'apply' });
  expect(labels(apply)).toEqual(['Apply *', 'Close', 'Later']);
  const test = summary({ questions: undefined }, { status: 'test' });
  expect(labels(test)).toEqual(['Commit *', 'Not yet']);
  const review = summary(
    { questions: undefined, then: ['resume source'] },
    { status: 'review', detail: { findings: { pending: 2, blocking: 0, deferred: 0 } } },
  );
  expect(labels(review)).toEqual(['Triage the findings *', 'Later']);
  expect(injectedLine('a', 1)).toBe('a injected (1 line).');
});

function mockPlatform(): Platform {
  return {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server, undefined, 1);
      return Promise.resolve(client);
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
    editText: () => Promise.resolve(null),
    pickFile: () => Promise.resolve(null),
  };
}

test('the mock serves the report card: summaries, inject, promote, modify and close', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = (agent?: string) =>
    desk.request('agent.report', { session, ...(agent ? { agent } : {}) });

  const first = await report();
  expect(first.summary?.agent.status).not.toBe('running');
  const survey = (await report('redis-survey')).summary!;
  expect(labels(survey)[0]).toBe('Inject *');
  const injected = await desk.request('agent.inject', { session, agent: 'redis-survey' });
  expect(injected.lineCount).toBe(1);
  const promoted = await desk.request('agent.promote', {
    session,
    agent: 'redis-survey',
    kind: 'implement',
  });
  expect([promoted.agent.kind, promoted.agent.promotedFrom, promoted.mode]).toEqual([
    'implement',
    'research',
    'fork',
  ]);
  expect(labels((await report('redis-bench')).summary!)[0]).toBe('Resume *');
  const modified = await desk.request('agent.modify', {
    session,
    agent: 'redis-bench',
    text: 'go on',
  });
  expect(modified.agent.status).toBe('running');
  const closedAgent = await desk.request('agent.close', { session, agent: 'redis-plan' });
  expect(closedAgent.agent.status).toBe('closed');
});

test('a plan reads as blocks, a fence nested in a list item kept as code', () => {
  const plan = [
    '# p: the plan as answered',
    '## Plan',
    '',
    '1. Create it with:',
    '',
    '   ```markdown',
    '   Requires Go.',
    '',
    '   Build with `go build`.',
    '   ```',
    '',
    '2. Check',
  ].join('\n');
  expect(markdownBlocks(plan)).toEqual([
    { type: 'heading', level: 1, text: 'p: the plan as answered' },
    { type: 'heading', level: 2, text: 'Plan' },
    { type: 'list', ordered: true, items: ['Create it with:'] },
    {
      type: 'code',
      lang: 'markdown',
      text: 'Requires Go.\n\nBuild with `go build`.',
      indent: 3,
    },
    { type: 'list', ordered: true, items: ['Check'] },
  ]);
  expect(markdownBlocks('```\nopen')).toEqual([
    { type: 'code', lang: '', text: 'open', indent: 0 },
  ]);
});

test('an agent waiting on its review offers only Later, naming the review', () => {
  const held = summary(
    { questions: undefined },
    { status: 'apply', blocked: true, blockedOn: 'cart-check', awaiting: 'cart-check' },
  );
  expect(nextOptions(held).map((option) => [option.type, option.label])).toEqual([
    ['later', 'Waiting on cart-check'],
  ]);
});
