import { expect, test } from 'vite-plus/test';
import { memoryTransportPair, type ReportSummaryData } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { createDesk } from '../src/desk/store.ts';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { firstOption, movedOption } from '../src/report/options.ts';
import ReportCard from '../src/report/ReportCard.vue';
import { markdownBlocks } from '../src/report/markdown.ts';
import { createReport } from '../src/report/store.ts';

const labels = (data: ReportSummaryData) =>
  data.options.map((option) => `${option.label}${option.recommended ? ' *' : ''}`);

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

test('the report store carries out the option the server listed', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const report = createReport(desk);

  const plan = (await report.load(session, 'redis-plan'))!;
  expect(labels(plan)).toEqual(['Answer the questions *', 'Implement next', 'Close', 'Later']);
  const answer = plan.options[0]!;
  expect(await report.next(session, 'redis-plan', answer)).toMatchObject({ open: 'questions' });

  const survey = (await report.load(session, 'redis-survey'))!;
  const injected = await report.next(session, 'redis-survey', survey.options[0]!);
  expect(injected.done).toBe('redis-survey injected (1 line).');
  expect(
    desk.state.snapshot!.workspaces[0]!.sessions[0]!.agents.map((agent) => agent.name),
  ).not.toContain('redis-survey');

  const bench = (await report.load(session, 'redis-bench'))!;
  expect((await report.next(session, 'redis-bench', bench.options[0]!)).done).toBe(
    'redis-bench resumes.',
  );
  const review = (await report.load(session, 'redis-review'))!;
  const later = review.options.find((option) => option.type === 'later')!;
  expect((await report.next(session, 'redis-review', later)).done).toBe('redis-review put off.');
  await expect(
    report.next(session, 'redis-review', { type: 'apply', label: 'Apply', recommended: false }),
  ).rejects.toThrow(/not one of the options/);
  desk.stop();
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

test('the card opens on the recommended option, else the first', () => {
  const plain = { recommended: false };
  expect(firstOption([plain, { recommended: true }])).toBe(1);
  expect(firstOption([plain, plain])).toBe(0);
  expect(firstOption([])).toBe(0);
});

test('the arrows, Home and End move among the options and stop at the ends', () => {
  expect(movedOption('ArrowDown', 0, 3)).toBe(1);
  expect(movedOption('ArrowRight', 2, 3)).toBe(2);
  expect(movedOption('ArrowUp', 0, 3)).toBe(0);
  expect(movedOption('ArrowLeft', 2, 3)).toBe(1);
  expect(movedOption('Home', 2, 3)).toBe(0);
  expect(movedOption('End', 0, 3)).toBe(2);
  expect(movedOption('a', 1, 3)).toBeNull();
  expect(movedOption('ArrowDown', 0, 0)).toBeNull();
});

test('the card itself takes the focus, so a click on its text keeps its keys', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const session = desk.state.snapshot!.workspaces[0]!.sessions[0]!.id;
  const html = await renderToString(createSSRApp(ReportCard, { desk, session, agent: null }));
  expect(html).toMatch(/<section[^>]*tabindex="-1"[^>]*data-testid="report-card"/);
  desk.stop();
});
