import { expect, test } from 'vite-plus/test';
import { type FindingData, memoryTransportPair, type QuestionData } from '@rucher/protocol';
import { serveMock } from '../src/mock/server.ts';
import type { Platform } from '../src/platform/index.ts';
import { openGesture } from '../src/desk/actions.ts';
import { cardOf } from '../src/desk/status.ts';
import { createDesk } from '../src/desk/store.ts';
import { permissionAnswers } from '../src/desk/permission.ts';
import {
  endLine as questionsEndLine,
  nextQuestion,
  questionHeader,
} from '../src/questions/questions.ts';
import { currentFinding, endLine, queued, routeDecision, routeText } from '../src/triage/triage.ts';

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
    order: null,
    recommendedRoute: null,
    routeOptions: [],
    ...patch,
  };
}

test('a question header counts its place', () => {
  expect(questionHeader(question(2))).toBe('Q 2/3');
});

test('the next question skips the answered and those put off, a discussed one first', () => {
  const questions = [question(1, { answer: 'yes' }), question(2), question(3)];
  expect(nextQuestion(questions, [], new Set())?.n).toBe(2);
  expect(nextQuestion(questions, [3], new Set())?.n).toBe(3);
  expect(nextQuestion(questions, [], new Set([2]))?.n).toBe(3);
  expect(nextQuestion(questions, [], new Set([2, 3]))).toBeUndefined();
});

test("the main's question is answered by index, multi-select as a list, free text first", () => {
  const asked = [
    { text: 'Store?', header: 'Store', options: [{ label: 'Redis' }], multiSelect: false },
    {
      text: 'Which caches?',
      header: 'Caches',
      options: [{ label: 'A' }, { label: 'B' }],
      multiSelect: true,
    },
  ];
  expect(permissionAnswers(asked, { 0: ['Redis'] }, {})).toBeNull();
  expect(permissionAnswers(asked, { 0: ['Redis'], 1: ['A', 'B'] }, {})).toEqual({
    0: 'Redis',
    1: ['A', 'B'],
  });
  expect(permissionAnswers(asked, { 0: ['Redis'] }, { 1: ' only sessions ' })).toEqual({
    0: 'Redis',
    1: 'only sessions',
  });
});

test("pass 1 follows the server's order, a picked block first", () => {
  const deciding = queued([finding(1, { order: 2 }), finding(2), finding(3, { order: 1 })]);
  expect(deciding.map((item) => item.n)).toEqual([3, 1]);
  expect(currentFinding(deciding, null)?.n).toBe(3);
  expect(currentFinding(deciding, 1)?.n).toBe(1);
  expect(currentFinding(deciding, 2)?.n).toBe(3);
});

test("pass 2 records the decision of the server's route", () => {
  const routed = finding(1, {
    routeOptions: [
      { route: 'in main', label: 'in this session', decision: 'fixed' },
      { route: 'plan', decision: 'spawned', kind: 'plan' },
      { route: 'ignore', decision: 'ignored' },
    ],
  });
  expect(routeText(routed, 'in main')).toBe('in this session');
  expect(routeText(routed, 'plan')).toBe('plan');
  expect(routeDecision(routed, { route: 'in main' })).toEqual({ n: 1, decision: 'fixed' });
  expect(routeDecision(routed, { route: 'ignore', reason: ' noise ' })).toEqual({
    n: 1,
    decision: 'ignored',
    reason: 'noise',
  });
  expect(routeDecision(routed, { route: 'plan', name: 'guard' })).toEqual({
    n: 1,
    decision: 'spawned',
    agent: 'guard',
    kind: 'plan',
  });
  expect(() => routeDecision(routed, { route: 'send back' })).toThrow('cannot take the route');
});

test('the end of a triage reads in one line, with what is left to the supervisor', () => {
  const result = {
    outcome: 'closed',
    note: '1 sent, 1 fixed, 0 ignored',
    findings: [finding(1, { decision: 'sent' }), finding(2, { decision: 'fixed' })],
    sent: [1],
    launched: [],
    proposals: [],
    planned: [],
    askedMain: true,
    deferred: 0,
  };
  expect(endLine('review', result as never)).toBe(
    'review triaged: 1 sent, 1 fixed, 0 ignored, closed. Sent back: 1. In this session: 2; it is asked to fix them.',
  );
  const more = { ...result, sent: [], launched: ['guard'], proposals: [4], askedMain: false };
  expect(endLine('review', more as never)).toBe(
    'review triaged: 1 sent, 1 fixed, 0 ignored, closed. Launched: guard. Launch proposals ready in Waiting: 1. In this session: 2; it was not asked: tell it yourself.',
  );
  expect(
    endLine('review', {
      ...result,
      outcome: 'deferred',
      deferred: 2,
      sent: [],
      findings: [],
    } as never),
  ).toBe('2 deferred: review stays open.');
});

test('the end of the questions tells the answers or what was put off', () => {
  expect(questionsEndLine('plan', [question(1, { answer: 'yes' })], 'review')).toBe(
    'Every question answered: plan moves to review.',
  );
  expect(questionsEndLine('plan', [question(1, { answer: 'yes' })], null)).toBe(
    'Every question of plan answered.',
  );
  expect(questionsEndLine('plan', [question(1), question(2, { answer: 'yes' })], 'answer')).toBe(
    '1 put off for later: plan keeps waiting on them.',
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
