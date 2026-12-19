import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type ReportSummaryData } from '@rucher/protocol';
import agentReport from '@rucher/protocol/fixtures/agent.report.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createPupitre } from '../src/pupitre/store.ts';
import { injectedLine, nextOptions } from '../src/report/next.ts';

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
    openInEditor: () => Promise.resolve(),
    pickFile: () => Promise.resolve(null),
  };
}

test('the mock serves the report card: summaries, inject, promote, modify and close', async () => {
  const pupitre = createPupitre(mockPlatform());
  await pupitre.start();
  const session = pupitre.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = (agent?: string) =>
    pupitre.request('agent.report', { session, ...(agent ? { agent } : {}) });

  const first = await report();
  expect(first.summary?.agent.status).not.toBe('running');
  const survey = (await report('redis-survey')).summary!;
  expect(labels(survey)[0]).toBe('Inject *');
  const injected = await pupitre.request('agent.inject', { session, agent: 'redis-survey' });
  expect(injected.lineCount).toBe(1);
  const promoted = await pupitre.request('agent.promote', {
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
  const modified = await pupitre.request('agent.modify', {
    session,
    agent: 'redis-bench',
    text: 'go on',
  });
  expect(modified.agent.status).toBe('running');
  const closedAgent = await pupitre.request('agent.close', { session, agent: 'redis-plan' });
  expect(closedAgent.agent.status).toBe('closed');
});
