import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { TOOLS } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function tool(carnet: Carnet, name: string, args: Record<string, unknown>): string {
  const definition = TOOLS.find((candidate) => candidate.name === name)!;
  return definition.run(carnet, SESSION, definition.schema.parse(args)).text;
}

const status = (carnet: Carnet, name: string) => carnet.agents.require(SESSION, name).status;

function review(carnet: Carnet, root: string) {
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'auth', { reportPath: join(root, 'auth.md'), hasQuestions: false });
  carnet.agents.start(SESSION, { name: 'auth-check', task: 't', kind: 'review', target: 'auth' });
  const report = join(root, 'auth-check.md');
  writeFileSync(report, '# r\n');
  carnet.agents.finishWith(SESSION, 'auth-check', {
    reportPath: report,
    findings: [
      { severity: 'blocking', text: 'No lock' },
      { severity: 'to_fix', text: 'No index' },
      { severity: 'suggestion', text: 'Rename' },
    ],
  });
}

function plan(carnet: Carnet, root: string) {
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const report = join(root, 'cache.md');
  writeFileSync(report, '# c\n\n## Plan\n\n1. x\n');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: report,
    questions: [
      { text: 'Where?', recommendation: 'Redis' },
      { text: 'How long?', recommendation: '1 h' },
    ],
  });
}

test('discuss on a finding holds it open, then its decision settles it and the triage resumes', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  const opened = tool(carnet, 'review_decide', {
    name: 'auth-check',
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'discuss' },
    ],
  });
  expect(opened).toBe(
    'decided 1 · 2 to decide, 1 to route of 3\nR 2/3 under discussion: end your turn; record it once settled',
  );
  expect(status(carnet, 'auth-check')).toBe('discussing');
  const listed = tool(carnet, 'review_findings', { name: 'auth-check' });
  expect(listed).toContain('2/3 [to_fix] — No index · 💬 discussing · route:');
  expect(listed.split('\n').at(-1)).toBe('next: discuss 2');
  expect(carnet.discussions.reminder(SESSION)).toBe(
    '💬 R 2/3 of auth-check under discussion: once settled, review_decide then review_findings to resume.',
  );
  const steps = tool(carnet, 'agent_report', { name: 'auth-check' });
  expect(steps).toContain('**Under discussion: R 2/3.**');
  expect(steps.indexOf('Under discussion')).toBeLessThan(steps.indexOf('review_findings(name)'));

  tool(carnet, 'review_decide', {
    name: 'auth-check',
    decisions: [{ n: 2, decision: 'ignored', reason: 'covered' }],
  });
  expect(status(carnet, 'auth-check')).toBe('review');
  expect(carnet.discussions.reminder(SESSION)).toBeUndefined();
  expect(tool(carnet, 'review_findings', { name: 'auth-check' }).split('\n').at(-1)).toBe(
    'next: decide',
  );
  expect(carnet.db.prepare('SELECT item, n, outcome FROM discussions').all()).toEqual([
    { item: 'finding', n: 2, outcome: 'ignored covered' },
  ]);
});

test('discuss is refused on a finding already decided', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  tool(carnet, 'review_decide', { name: 'auth-check', decisions: [{ n: 1, decision: 'fix' }] });
  tool(carnet, 'review_decide', { name: 'auth-check', decisions: [{ n: 1, decision: 'fixed' }] });
  expect(() =>
    tool(carnet, 'review_decide', {
      name: 'auth-check',
      decisions: [{ n: 1, decision: 'discuss' }],
    }),
  ).toThrow(/already decided: nothing to discuss/);
  expect(status(carnet, 'auth-check')).toBe('review');
});

test('a finding deferred in this round stays out of To decide until the round ends', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  tool(carnet, 'review_decide', {
    name: 'auth-check',
    decisions: [{ n: 1, decision: 'deferred' }],
  });
  const again = tool(carnet, 'review_findings', { name: 'auth-check' });
  expect(again.split('\n')[0]).toBe(
    'auth-check: 2 to decide (1 deferred this round), 0 to route of 3 · target auth',
  );
  expect(again).not.toContain('1/3');
  tool(carnet, 'review_decide', {
    name: 'auth-check',
    decisions: [
      { n: 2, decision: 'ignored', reason: 'no' },
      { n: 3, decision: 'ignored', reason: 'no' },
    ],
  });
  const next = tool(carnet, 'review_findings', { name: 'auth-check' });
  expect(next.split('\n')[0]).toBe(
    'auth-check: 1 to decide (1 deferred), 0 to route of 3 · target auth',
  );
  expect(next).toContain('1/3 [blocking] — No lock · deferred');
});

test('discuss on a question leaves it open; an answer or later settles it', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  expect(
    tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'discuss' }] }),
  ).toBe('Q 1/2 under discussion: end your turn; record it once settled');
  expect(status(carnet, 'cache')).toBe('discussing');
  const listed = tool(carnet, 'agent_questions', { name: 'cache' });
  expect(listed).toContain('1/2 Where? · 💬 discussing');
  expect(listed.split('\n').at(-1)).toBe('next: discuss 1');
  expect(carnet.discussions.reminder(SESSION)).toContain(
    'Q 1/2 of cache under discussion: once settled, agent_answer then agent_questions',
  );
  expect(carnet.status.session(carnet.sessions.require(SESSION)).waiting[0]).toMatchObject({
    name: 'cache',
    action: 'discuss',
  });

  tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'later' }] });
  expect(status(carnet, 'cache')).toBe('answer');
  expect(carnet.discussions.reminder(SESSION)).toBeUndefined();

  tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 2, answer: 'discuss' }] });
  tool(carnet, 'agent_answer', {
    name: 'cache',
    answers: [
      { n: 1, answer: 'Redis' },
      { n: 2, answer: '2 h' },
    ],
  });
  expect(status(carnet, 'cache')).toBe('review');
  expect(carnet.discussions.inSession(SESSION)).toEqual([]);
});

test('a new hand-in settles the discussions of the items it replaces', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'discuss' }] });
  carnet.agents.step(SESSION, { name: 'cache', step: 'answered', next: 'running' });
  const report = join(root, 'cache-2.md');
  writeFileSync(report, '# c\n');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: report,
    questions: [{ text: 'Which TTL?', recommendation: '1 h' }],
  });
  expect(status(carnet, 'cache')).toBe('answer');
  expect(carnet.discussions.inSession(SESSION)).toEqual([]);
});

test('a dropped agent keeps no discussion in the reminder', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 1, answer: 'discuss' }] });
  carnet.agents.drop(SESSION, 'cache');
  expect(carnet.discussions.reminder(SESSION)).toBeUndefined();
});

test('a closed review reopened by override can be discussed, then closes again', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  const all = [1, 2, 3].map((n) => ({ n, decision: 'ignored', reason: 'no' }));
  tool(carnet, 'review_decide', { name: 'auth-check', decisions: all });
  expect(status(carnet, 'auth-check')).toBe('closed');
  tool(carnet, 'review_decide', {
    name: 'auth-check',
    decisions: [{ n: 1, decision: 'fix' }],
    override: true,
  });
  tool(carnet, 'review_decide', { name: 'auth-check', decisions: [{ n: 1, decision: 'discuss' }] });
  expect(status(carnet, 'auth-check')).toBe('discussing');
  expect(
    tool(carnet, 'review_decide', { name: 'auth-check', decisions: [{ n: 1, decision: 'fixed' }] }),
  ).toContain('auth-check triaged: 0 sent, 1 fixed, 2 ignored, closed');
  expect(status(carnet, 'auth-check')).toBe('closed');
});

test('each discussion opened or settled moves the feed, even when the status stays', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  const discussions = (since: number) =>
    carnet.changes
      .since(since)
      .filter((change) => change.entity === 'discussion')
      .map((change) => [change.op, change.payload]);
  const decide = (n: number, decision: string) =>
    tool(carnet, 'review_decide', { name: 'auth-check', decisions: [{ n, decision }] });

  let seq = carnet.changes.lastSeq();
  decide(1, 'discuss');
  expect(discussions(seq)).toEqual([
    ['insert', expect.objectContaining({ item: 'finding', n: 1, settled: 0 })],
  ]);

  seq = carnet.changes.lastSeq();
  decide(2, 'discuss');
  expect(status(carnet, 'auth-check')).toBe('discussing');
  expect(carnet.changes.lastSeq()).toBeGreaterThan(seq);
  expect(discussions(seq)).toEqual([
    ['insert', expect.objectContaining({ item: 'finding', n: 2, settled: 0 })],
  ]);

  seq = carnet.changes.lastSeq();
  decide(1, 'fix');
  expect(status(carnet, 'auth-check')).toBe('discussing');
  expect(discussions(seq)).toEqual([
    ['update', expect.objectContaining({ item: 'finding', n: 1, settled: 1 })],
  ]);
});

test('a thread opens like discuss, keeps its thread when opened again, and lists with its proposal', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  const { discussion, opened } = carnet.discussions.openThread(SESSION, 'cache', 'question', 2);
  expect(opened).toBe(true);
  expect(discussion).toMatchObject({ agent: 'cache', item: 'question', n: 2, proposal: null });
  expect(status(carnet, 'cache')).toBe('discussing');
  const again = carnet.discussions.openThread(SESSION, 'cache', 'question', 2);
  expect(again).toMatchObject({ opened: false, discussion: { id: discussion.id } });
  expect(() => carnet.discussions.openThread(SESSION, 'cache', 'question', 9)).toThrow(
    /No question 9/,
  );
  expect(carnet.discussions.listThreads(SESSION, 'cache')).toHaveLength(1);
  expect(carnet.discussions.listThreads(SESSION)).toHaveLength(1);

  const proposed = carnet.discussions.proposeOutcome(SESSION, 'cache', {
    item: 'question',
    n: 2,
    answer: ' 2 h ',
  });
  expect(proposed.proposal).toEqual({ answer: '2 h' });
  expect(carnet.discussions.listThreads(SESSION, 'cache')[0]?.proposal).toEqual({ answer: '2 h' });

  tool(carnet, 'agent_answer', { name: 'cache', answers: [{ n: 2, answer: '2 h' }] });
  expect(carnet.discussions.byId(discussion.id)?.settledAt).not.toBeNull();
  expect(() => carnet.discussions.requireThread(SESSION, discussion.id)).toThrow(/settled/);
  expect(carnet.discussions.thread(SESSION, discussion.id).discussion.id).toBe(discussion.id);
  expect(() => carnet.discussions.thread(SESSION, 99)).toThrow(/No thread 99/);
});

test('a proposal takes what its item takes, and a discussion to hold it', () => {
  const { carnet, root } = withSession();
  review(carnet, root);
  carnet.discussions.openThread(SESSION, 'auth-check', 'finding', 2);
  const propose = (input: Record<string, unknown>) =>
    carnet.discussions.proposeOutcome(SESSION, 'auth-check', {
      item: 'finding',
      n: 2,
      ...input,
    });
  expect(() => propose({ answer: 'x' })).toThrow(/takes a decision/);
  expect(() => propose({})).toThrow(/takes a decision/);
  expect(() => propose({ decision: 'ignored' })).toThrow(/needs a reason/);
  expect(propose({ decision: 'ignored', reason: 'a rename' }).proposal).toEqual({
    decision: 'ignored',
    reason: 'a rename',
  });
  expect(() => propose({ n: 3, decision: 'fix' })).toThrow(/finding 3 under discussion/);
  expect(() =>
    carnet.discussions.proposeOutcome(SESSION, 'auth-check', {
      item: 'question',
      n: 1,
      decision: 'fix',
    }),
  ).toThrow(/under discussion/);
});

test('the first message of a thread opens it, the next ones name the item', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  const { discussion } = carnet.discussions.openThread(SESSION, 'cache', 'question', 1);
  const first = carnet.discussions.message(discussion, 'why Redis?');
  expect(first).toMatch(
    /^<rucher-context>\nThe supervisor opens a discussion with you on question Q 1\/2/,
  );
  expect(first).toContain('Where?\nRecommendation: Redis');
  expect(first).toContain('call discussion_propose with an answer');
  expect(first.endsWith('</rucher-context>\n\nwhy Redis?')).toBe(true);
  carnet.discussions.startTurn(discussion.id, 'e7');
  const started = carnet.discussions.byId(discussion.id)!;
  expect(started.startedAtRef).toBe('e7');
  expect(carnet.discussions.message(started, 'and a TTL?')).toBe(
    '<rucher-context>\nRe Q 1/2\n</rucher-context>\n\nand a TTL?',
  );
});

test('discussion_propose is a tool of the discussing agent, in a server session', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  carnet.discussions.openThread(SESSION, 'cache', 'question', 1);
  expect(
    tool(carnet, 'discussion_propose', { name: 'cache', item: 'question', n: 1, answer: 'Redis' }),
  ).toBe('Q 1/2 proposal recorded: end your turn, the supervisor confirms it');
  const definition = TOOLS.find((candidate) => candidate.name === 'discussion_propose')!;
  expect(definition).toMatchObject({ caller: 'agent', modes: ['server'] });
  expect(carnet.discussions.listThreads(SESSION)[0]?.proposal).toEqual({ answer: 'Redis' });
});

test('an agent back at work stays running when a thread settles, and its hand-in is published', () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  carnet.agents.answer(SESSION, 'cache', [
    { n: 1, answer: 'discuss' },
    { n: 2, answer: 'discuss' },
  ]);
  expect(status(carnet, 'cache')).toBe('discussing');
  carnet.agents.modify(SESSION, 'cache', 'Rework it');
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'Redis' }]);
  expect(status(carnet, 'cache')).toBe('running');
});

test("a pending end is published at the turn's end while the agent is discussing", () => {
  const { carnet, root } = withSession();
  plan(carnet, root);
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'discuss' }]);
  const { id } = carnet.agents.require(SESSION, 'cache');
  carnet.agents.setHarnessRef(id, 'sdk-1');
  carnet.agents.finishWith(SESSION, 'cache', { reportPath: join(root, 'cache.md') });
  expect(carnet.agents.byId(id)?.status).toBe('discussing');
  expect(carnet.agents.turnEnded(id)).toMatchObject({ pendingStatus: null });
  expect(status(carnet, 'cache')).not.toBe('discussing');
});

test("a thread opened before the turn's end keeps the agent discussing once it is published", () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'plan' });
  const { id } = carnet.agents.require(SESSION, 'cache');
  carnet.agents.setHarnessRef(id, 'sdk-1');
  carnet.agents.finishWith(SESSION, 'cache', {
    reportPath: '/tmp/cache.md',
    questions: [{ text: 'Where?', recommendation: 'Redis' }],
  });
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'discuss' }]);
  expect(status(carnet, 'cache')).toBe('running');
  expect(carnet.agents.turnEnded(id)).toMatchObject({ status: 'discussing', pendingStatus: null });
  expect(carnet.agents.turnEnded(id)).toBeUndefined();
  carnet.agents.answer(SESSION, 'cache', [{ n: 1, answer: 'later' }]);
  expect(status(carnet, 'cache')).toBe('answer');
});
