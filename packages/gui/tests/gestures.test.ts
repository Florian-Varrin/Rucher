import { expect, test } from 'vite-plus/test';
import { type FindingData, memoryTransportPair, type QuestionData } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { openGesture } from '../src/desk/actions.ts';
import { cardOf } from '../src/desk/status.ts';
import { createDesk } from '../src/desk/store.ts';
import {
  askAnswers,
  askedQuestions,
  nextQuestion,
  questionHeader,
  questionOptions,
} from '../src/questions/questions.ts';
import {
  inMainMessage,
  plannedAgents,
  recommendedRoute,
  routeChoices,
  routeDecision,
  kindWords,
  spawnName,
  toDecide,
} from '../src/triage/triage.ts';

function question(n: number, patch: Partial<QuestionData> = {}): QuestionData {
  return {
    n,
    total: 3,
    text: `Question ${n}`,
    context: null,
    recommendation: 'yes',
    alternatives: ['no'],
    answer: null,
    answeredAt: null,
    options: [],
    ...patch,
  };
}

function finding(n: number, patch: Partial<FindingData> = {}): FindingData {
  return {
    n,
    total: 4,
    severity: 'to_fix',
    location: null,
    text: `Finding ${n}`,
    fix: null,
    decision: null,
    reason: null,
    route: null,
    spawnName: null,
    spawnKind: null,
    spawnedAgent: null,
    deliveredAt: null,
    deferredThisRound: false,
    ...patch,
  };
}

test('a question offers its recommendation, its alternatives, then Later', () => {
  expect(questionOptions(question(1))).toEqual([
    { label: 'yes (Recommended)', answer: 'yes', recommended: true },
    { label: 'no', answer: 'no', recommended: false },
    { label: 'Later', answer: 'later', recommended: false },
  ]);
  expect(questionOptions(question(1, { alternatives: [] }))[1]).toEqual({
    label: "I'll answer freely",
    answer: null,
    recommended: false,
  });
  expect(questionHeader(question(2))).toBe('Q 2/3');
});

test('the next question skips the answered and those put off, a discussed one first', () => {
  const questions = [question(1, { answer: 'yes' }), question(2), question(3)];
  expect(nextQuestion(questions, [], new Set())?.n).toBe(2);
  expect(nextQuestion(questions, [3], new Set())?.n).toBe(3);
  expect(nextQuestion(questions, [], new Set([2]))?.n).toBe(3);
  expect(nextQuestion(questions, [], new Set([2, 3]))).toBeUndefined();
});

test("AskUserQuestion's answers go by question text, multi-select joined, free text first", () => {
  const input = {
    questions: [
      { question: 'Store?', header: 'Store', options: [{ label: 'Redis' }], multiSelect: false },
      {
        question: 'Which caches?',
        header: 'Caches',
        options: [{ label: 'A' }, { label: 'B' }],
        multiSelect: true,
      },
    ],
  };
  const questions = askedQuestions(input)!;
  expect(questions[0]!.options).toEqual([{ label: 'Redis', description: '' }]);
  expect(askAnswers(questions, { 'Store?': ['Redis'] }, {})).toBeNull();
  expect(askAnswers(questions, { 'Store?': ['Redis'], 'Which caches?': ['A', 'B'] }, {})).toEqual({
    0: 'Redis',
    1: 'A, B',
  });
  expect(
    askAnswers(questions, { 'Store?': ['Redis'] }, { 'Which caches?': ' only sessions ' }),
  ).toEqual({ 0: 'Redis', 1: 'only sessions' });
  expect(askedQuestions({ command: 'ls' })).toBeNull();
});

test('pass 1 takes blocking first, deferred earlier last, and leaves this round deferred', () => {
  const findings = [
    finding(1, { severity: 'suggestion' }),
    finding(2, { decision: 'deferred', severity: 'blocking' }),
    finding(3, { severity: 'blocking' }),
    finding(4, { decision: 'deferred', deferredThisRound: true }),
    finding(5, { decision: 'fix' }),
    finding(6, { decision: 'ignored' }),
  ];
  expect(toDecide(findings, []).map((item) => item.n)).toEqual([3, 1, 2]);
  expect(toDecide(findings, [4]).map((item) => item.n)).toEqual([3, 1, 2, 4]);
});

test('pass 2 routes: the recommended one, decisions and the planned agents', () => {
  const routes = ['send back', 'in main', 'implement', 'plan', 'research'];
  expect(recommendedRoute(routes, finding(1, { route: 'plan' }), false)).toBe('plan');
  expect(recommendedRoute(routes, finding(1, { route: 'plan' }), true)).toBe('send back');
  expect(recommendedRoute(routes, finding(1, { route: 'gone' }), false)).toBe('send back');
  expect(routeChoices(routes, 'plan')).toEqual(['plan', 'send back', 'in main', 'implement']);
  expect(routeDecision(1, { route: 'send back' })).toEqual({ n: 1, decision: 'sent' });
  expect(routeDecision(1, { route: 'in main' })).toEqual({ n: 1, decision: 'fixed' });
  expect(routeDecision(1, { route: 'promote implement' })).toEqual({ n: 1, decision: 'promoted' });
  expect(routeDecision(1, { route: 'ignore', reason: ' noise ' })).toEqual({
    n: 1,
    decision: 'ignored',
    reason: 'noise',
  });
  expect(routeDecision(1, { route: 'plan', name: 'guard' })).toEqual({
    n: 1,
    decision: 'spawned',
    agent: 'guard',
    kind: 'plan',
  });
  expect(spawnName(finding(1, { location: 'src/Session Store.ts:40' }))).toBe('fix-session-store');
  expect(spawnName(finding(7))).toBe('fix-7');
  const kinds = new Set(['plan', 'impl']);
  expect(spawnName(finding(2, { location: 'src/launch-plan.ts:9' }), kinds)).toBe('fix-launch');
  expect(spawnName(finding(3, { location: 'plan.ts' }), kinds)).toBe('fix-3');
  const spawned = { decision: 'spawned' as const, spawnName: 'guard', spawnKind: 'plan' };
  expect(
    plannedAgents([
      finding(1, spawned),
      finding(2, spawned),
      finding(3, { ...spawned, spawnedAgent: 9 }),
    ]),
  ).toEqual([{ name: 'guard', kind: 'plan', n: [1, 2] }]);
  expect(inMainMessage('check', [finding(2, { location: 'a.ts:1', fix: 'do it' })])).toBe(
    'Fix in main, one at a time, these findings of check:\n2. [to_fix] a.ts:1: Finding 2 (fix: do it)',
  );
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
  };
}

test('the mock plays the cards: questions answered, findings triaged, a permission per agent', async () => {
  const desk = createDesk(mockPlatform());
  await desk.start();
  const view = () => desk.state.snapshot!.workspaces[0]!.sessions[0]!;
  const agent = (name: string) => view().agents.find((item) => item.name === name)!;
  expect(cardOf(agent('redis-plan'))).toBe('questions');
  expect(cardOf(agent('redis-review'))).toBe('triage');
  const quiet = { ...agent('redis-plan'), status: 'review', action: 'validate' };
  expect(cardOf(quiet)).toBe('report');
  expect(cardOf({ ...quiet, blocked: true })).toBeNull();
  expect(cardOf({ ...quiet, status: 'running' })).toBeNull();
  expect(
    desk.state.snapshot!.runners.map((runner) => [
      runner.agent,
      runner.permissions.map((item) => item.id),
    ]),
  ).toEqual([
    [null, ['perm-3', 'perm-ask']],
    ['redis-client', []],
    ['redis-impl', ['perm-impl']],
  ]);

  const session = view().id;
  const target = { session, agent: 'redis-plan' };
  const answered = await desk.request('questions.answer', {
    ...target,
    answers: [
      { n: 1, answer: 'ioredis' },
      { n: 2, answer: '300 seconds' },
    ],
  });
  expect(answered.status).toBe('review');

  const review = { session, agent: 'redis-review' };
  await desk.request('findings.decide', {
    ...review,
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'fix' },
    ],
  });
  const closed = await desk.request('findings.decide', {
    ...review,
    decisions: [
      { n: 1, decision: 'sent' },
      { n: 2, decision: 'fixed' },
    ],
  });
  expect([closed.outcome, closed.sent]).toEqual(['closed', [1]]);
  for (
    let attempt = 0;
    attempt < 100 && view().agents.some((a) => a.name === 'redis-review');
    attempt++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(view().agents.map((item) => item.name)).not.toContain('redis-review');
});

test('a gesture opens in the main: the main is selected, never the agent', async () => {
  const selected: unknown[] = [];
  const opened: unknown[] = [];
  const desk = { select: (target: unknown) => selected.push(target) };
  const center = { open: (view: unknown) => opened.push(view) };
  const agent = (patch: object = {}) =>
    ({ name: 'plan', status: 'review', action: 'validate', blocked: false, ...patch }) as never;

  await openGesture(desk, center, 's1', agent({ status: 'answer' }), true);
  await openGesture(desk, center, 's1', agent({ action: 'triage' }), true);
  await openGesture(desk, center, 's1', agent(), true);
  await openGesture(desk, center, 's1', agent({ status: 'answer' }), true, 'report');
  expect(selected).toEqual(Array(4).fill({ session: 's1', agent: null }));
  expect(opened).toEqual([
    { type: 'questions', session: 's1', agent: 'plan' },
    { type: 'triage', session: 's1', agent: 'plan' },
    { type: 'report', session: 's1', agent: 'plan' },
    { type: 'report', session: 's1', agent: 'plan' },
  ]);

  await openGesture(desk, center, 's1', agent({ status: 'running' }), true);
  await openGesture(desk, center, 's1', agent(), false);
  expect(selected).toHaveLength(4);
  expect(opened).toHaveLength(4);
});

test('a discussing agent opens what is still to decide', () => {
  const discussing = (detail: object) =>
    ({ status: 'discussing', action: 'discuss', blocked: false, detail }) as never;
  expect(cardOf(discussing({ questions: 1 }))).toBe('questions');
  expect(cardOf(discussing({ findings: { pending: 2 } }))).toBe('triage');
  expect(cardOf(discussing({}))).toBe('report');
});

test('the kind words leave out the names Carnet reads as a kind', () => {
  const words = kindWords([
    { name: 'plan', abbr: 'pl' },
    { name: 'review', abbr: null },
  ]);
  expect([...words]).toEqual(expect.arrayContaining(['plan', 'pl', 'review', 'impl']));
});
