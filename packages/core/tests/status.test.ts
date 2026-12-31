import { expect, test } from 'vite-plus/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  formatClock,
  KIND_TAG_PATTERN,
  renderStatus,
  renderStatusLine,
  sanitizeNote,
  stepAgent,
} from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

test('sanitizeNote strips backticks and paths, caps at 60 characters', () => {
  expect(sanitizeNote('keep `the cache` in src/cache.ts and ./tmp')).toBe('keep the cache in and');
  expect(sanitizeNote('Step 11 Preview/Run — applying')).toBe('Step 11 Preview/Run — applying');
  expect(sanitizeNote('see /home/me/x and ~/y and a/b/c')).toBe('see and and');
  const long = sanitizeNote('x'.repeat(80));
  expect(long).toHaveLength(60);
  expect(long.endsWith('…')).toBe(true);
  expect(sanitizeNote('  spaced   out  ')).toBe('spaced out');
});

test('formatClock pads hours and minutes', () => {
  expect(formatClock(new Date(2026, 0, 1, 9, 5))).toBe('09:05');
});

test('waiting order is questions, then by next action, unless reordered', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'first-check', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'apply-me', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'ask', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'runner', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'first-check', { reportPath: 'a.md', hasQuestions: false });
  carnet.agents.update(SESSION, 'apply-me', { status: 'apply' });
  carnet.agents.finish(SESSION, 'ask', { reportPath: 'b.md', hasQuestions: true });

  const session = carnet.sessions.require(SESSION);
  const view = carnet.status.session(session);
  expect(view.waiting.map((line) => line.name)).toEqual(['ask', 'first-check', 'apply-me']);
  expect(view.running.map((line) => line.name)).toEqual(['runner']);

  carnet.agents.reorderQueue(SESSION, ['apply-me', 'ask']);
  expect(carnet.status.session(session).waiting.map((line) => line.name)).toEqual([
    'apply-me',
    'ask',
    'first-check',
  ]);
});

test('table line keeps text and status, sanitized', () => {
  const { carnet } = withSession();
  expect(carnet.table.set(SESSION, { text: 'Step 1 — `x`', status: 'review' })).toMatchObject({
    text: 'Step 1 — x',
    status: 'review',
  });
  carnet.table.clear(SESSION);
  expect(carnet.table.get(SESSION)).toBeUndefined();
});

test('renderStatus matches the spec format', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'setParent fix (develop)', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'Step 13', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'setParent fix (develop)', {
    reportPath: 'r.md',
    hasQuestions: false,
  });
  carnet.agents.update(SESSION, 'setParent fix (develop)', {
    status: 'review',
    note: 'review, name branch',
  });
  carnet.agents.update(SESSION, 'Step 13', { status: 'running', note: 'bricks moved to sidebar' });
  carnet.table.set(SESSION, { text: 'Step 11 Preview/Run — applying' });
  carnet.turn.start(SESSION);

  const view = {
    ...carnet.status.view({ session: SESSION }),
    at: new Date(2026, 0, 1, 16, 41).toISOString(),
  };
  expect(renderStatus(view)).toBe(
    [
      '16:41',
      '',
      'Main',
      '  ⚙️ Step 11 Preview/Run — applying (main working)',
      '',
      'Waiting on the user',
      '  1. 👀 [pl] setParent fix (develop)  validate · plan — review, name branch',
      '',
      'No job',
      '  👀 [pl] setParent fix (develop)  validate · plan — review, name branch',
      '  ⏳ [pl] Step 13 — bricks moved to sidebar',
      '',
      '[pl] plan',
      '⚙️ main working · ⏸ waiting on the user · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · 🚧 blocked · ⏳ running',
    ].join('\n'),
  );
});

test('renderStatus without table and with empty sections', () => {
  const { carnet } = withSession();
  const view = carnet.status.view({ session: SESSION });
  expect(renderStatus(view)).toContain('Waiting on the user\n  nothing\n\n⚙️');
  expect(renderStatus(view)).toContain('Main\n  idle\n\nWaiting on the user');
});

function mainLine(carnet: ReturnType<typeof withSession>['carnet']): string | undefined {
  const text = renderStatus(carnet.status.view({ session: SESSION }));
  const lines = text.split('\n');
  const index = lines.indexOf('Main');
  return index < 0 ? undefined : lines[index + 1];
}

test('the Main line follows the turn: working, waiting, then the table status', () => {
  const { carnet } = withSession();
  expect(mainLine(carnet)).toBe('  idle');
  carnet.turn.start(SESSION);
  expect(mainLine(carnet)).toBe('  ⚙️ main working');
  carnet.turn.wait(SESSION);
  expect(mainLine(carnet)).toBe('  ⏸ waiting on the user');
  carnet.table.set(SESSION, { text: 'cart applied, test next', status: 'test' });
  expect(mainLine(carnet)).toBe('  ⏸ cart applied, test next (waiting on the user)');
  carnet.turn.start(SESSION);
  expect(mainLine(carnet)).toBe('  ⚙️ cart applied, test next (main working)');
  carnet.turn.end(SESSION);
  expect(mainLine(carnet)).toBe('  🧪 cart applied, test next');
  carnet.table.clear(SESSION);
  expect(mainLine(carnet)).toBe('  idle');
});

test('a failed turn shows its mark until the next turn starts', () => {
  const { carnet } = withSession();
  carnet.turn.fail(SESSION);
  expect(mainLine(carnet)).toBe('  ⚠ turn failed');
  carnet.table.set(SESSION, { text: 'cart applying' });
  expect(mainLine(carnet)).toBe('  ⚠ cart applying (turn failed)');
  carnet.turn.start(SESSION);
  expect(mainLine(carnet)).toBe('  ⚙️ cart applying (main working)');
});

test('an agent named on the Main line leaves Waiting on the user until the line moves on', () => {
  const { carnet } = withSession();
  for (const name of ['cart', 'cart-badge']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'implement' });
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  }
  const waiting = () =>
    carnet.status.session(carnet.sessions.require(SESSION)).waiting.map((line) => line.name);
  expect(waiting()).toEqual(['cart', 'cart-badge']);
  stepAgent(carnet, SESSION, { name: 'cart', step: 'applying' });
  expect(waiting()).toEqual(['cart-badge']);
  carnet.table.set(SESSION, { text: 'cart-badge review' });
  expect(waiting()).toEqual(['cart']);
});

test('a Main line written before the hand-in does not hide the agent', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'plan' });
  carnet.table.set(SESSION, { text: 'cart revising plan' });
  carnet.agents.finish(SESSION, 'cart', { reportPath: 'r.md', hasQuestions: false });
  const read = () => carnet.status.view({ session: SESSION });
  const listed = () => {
    const [session] = read().sessions;
    return [session?.waiting.map((line) => line.name), session?.waitingCount];
  };
  expect(listed()).toEqual([['cart'], 1]);
  expect(carnet.status.waitingCount(carnet.sessions.require(SESSION))).toBe(1);
  expect(renderStatus(read())).not.toContain('Waiting on the user\n  nothing');
  carnet.table.set(SESSION, { text: 'cart plan under discussion' });
  expect(listed()).toEqual([[], 0]);
  expect(carnet.status.waitingCount(carnet.sessions.require(SESSION))).toBe(0);
  expect(renderStatus(read())).toContain('Waiting on the user\n  nothing');
});

function handedIn(kind: 'plan' | 'implement' = 'plan') {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind });
  carnet.agents.start(SESSION, { name: 'worker', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'cart', { reportPath: 'r.md', hasQuestions: false });
  const waiting = () => {
    const session = carnet.sessions.require(SESSION);
    const names = carnet.status.session(session).waiting.map((line) => line.name);
    expect(carnet.status.waitingCount(session)).toBe(names.length);
    return names;
  };
  return { carnet, waiting };
}

test('a blocker closing outdates a line written while it held the agent', () => {
  const { carnet, waiting } = handedIn();
  carnet.agents.update(SESSION, 'cart', { status: 'review', blockedOn: 'worker' });
  carnet.table.set(SESSION, { text: 'cart waits on worker' });
  expect(waiting()).toEqual([]);
  carnet.agents.drop(SESSION, 'worker');
  expect(waiting()).toEqual(['cart']);
});

test('a recall from Later outdates a line written while the agent was put off', () => {
  const { carnet, waiting } = handedIn();
  stepAgent(carnet, SESSION, { name: 'cart', step: 'later_after', after: 'worker' });
  carnet.table.set(SESSION, { text: 'cart put off until worker is done' });
  expect(waiting()).toEqual([]);
  carnet.agents.finish(SESSION, 'worker', { reportPath: 'w.md', hasQuestions: false });
  expect(waiting()).toEqual(['cart', 'worker']);
});

test('a blocked apply outdates a line written while it ran', () => {
  const { carnet, waiting } = handedIn('implement');
  const agent = carnet.agents.get(SESSION, 'cart')!;
  const [entry] = carnet.applies.enqueue([{ agentId: agent.id, repos: ['/repo'] }]);
  carnet.table.set(SESSION, { text: 'cart being applied' });
  expect(waiting()).toEqual([]);
  carnet.applies.lock({ repos: ['/repo'], operation: 'apply', applyId: entry!.id });
  carnet.applies.move(entry!.id, 'blocked', {
    blocked: [{ repo: '/repo', cause: 'conflict', files: ['a'], lines: [] }],
  });
  expect(waiting()).toEqual(['cart']);
});

test('deferring the review that held an agent outdates an older line', () => {
  const { carnet, waiting } = handedIn('implement');
  carnet.agents.start(SESSION, { name: 'check', task: 't', kind: 'review', target: 'cart' });
  carnet.findings.replace(SESSION, 'check', [{ severity: 'blocking', text: 'x' }]);
  carnet.agents.finish(SESSION, 'check', { reportPath: 'c.md', hasQuestions: false });
  carnet.table.set(SESSION, { text: 'cart waits on its review' });
  expect(waiting()).toEqual(['check']);
  carnet.findings.decide(SESSION, 'check', [{ n: 1, decision: 'deferred' }]);
  expect(waiting()).toContain('cart');
});

test('a move to discussing keeps the agent on the Main line, an answer lists it', () => {
  const { carnet, waiting } = handedIn();
  carnet.table.set(SESSION, { text: 'cart plan under discussion' });
  carnet.agents.update(SESSION, 'cart', { status: 'discussing' });
  expect(waiting()).toEqual([]);
  carnet.table.set(SESSION, { text: 'cart questions' });
  stepAgent(carnet, SESSION, { name: 'cart', step: 'answered' });
  expect(carnet.table.get(SESSION)?.text).toBe('cart questions');
  expect(waiting()).toEqual(['cart']);
});

test('every open agent shows in a section, Running taking those no other one shows', () => {
  const { carnet } = withSession();
  for (const name of ['cart', 'cart-badge', 'worker']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'implement' });
  }
  for (const name of ['cart', 'cart-badge']) {
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  }
  carnet.table.set(SESSION, { text: 'cart review' });
  const view = carnet.status.session(carnet.sessions.require(SESSION));
  expect(view.waiting.map((line) => line.name)).toEqual(['cart-badge']);
  expect(view.running.map((line) => line.name)).toEqual(['cart', 'worker']);
  const shown = [...view.waiting, ...view.blocked, ...view.running].map((line) => line.name);
  expect(shown.toSorted()).toEqual(view.agents.map((line) => line.name).toSorted());
});

test('an applied agent clears the Main line and waits first, under test', () => {
  const { carnet } = withSession();
  for (const name of ['cart', 'cart-badge']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'implement' });
    carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions: false });
  }
  const waiting = () =>
    carnet.status.session(carnet.sessions.require(SESSION)).waiting.map((line) => line.name);
  stepAgent(carnet, SESSION, { name: 'cart-badge', step: 'applying' });
  stepAgent(carnet, SESSION, { name: 'cart-badge', step: 'applied' });
  expect(carnet.table.get(SESSION)).toBeUndefined();
  expect(waiting()).toEqual(['cart-badge', 'cart']);
});

test('a step replaces the agent note with its own, or clears it', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'cart', task: 't', kind: 'implement' });
  carnet.agents.finish(SESSION, 'cart', { reportPath: 'r.md', hasQuestions: true });
  carnet.agents.update(SESSION, 'cart', { status: 'answer', note: 'question 1 of 6 asked' });
  stepAgent(carnet, SESSION, { name: 'cart', step: 'answered', note: '6 answers' });
  expect(carnet.agents.get(SESSION, 'cart')?.note).toBe('6 answers');
  stepAgent(carnet, SESSION, { name: 'cart', step: 'applying' });
  expect(carnet.agents.get(SESSION, 'cart')?.note).toBeNull();
  carnet.agents.update(SESSION, 'cart', { status: 'apply', note: 'kept' });
  carnet.agents.update(SESSION, 'cart', { status: 'apply' });
  expect(carnet.agents.get(SESSION, 'cart')?.note).toBe('kept');
});

test('a custom kind shows its own tag, and the legend lists only the kinds on screen', () => {
  const { carnet, root } = withSession();
  const directory = join(root, 'definition', 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'deep-plan.md'), '---\nextends: plan\nabbr: dp\n---\n');
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'deep-plan' });
  carnet.agents.start(SESSION, { name: 'auth', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'cache', { reportPath: 'r.md', hasQuestions: true });

  const view = carnet.status.view({ session: SESSION });
  const text = renderStatus(view);
  expect(text).toContain('  1. ❓ [dp] cache');
  expect(text).toContain('  ⏳ [pl] auth');
  expect(text.split('\n').at(-2)).toBe('[dp] deep-plan · [pl] plan');
  expect(renderStatusLine(view.sessions[0]!)).toContain('next: ❓ [dp] cache');
  expect(KIND_TAG_PATTERN.test('[dp]')).toBe(true);
  expect(KIND_TAG_PATTERN.test('[Dp]')).toBe(false);
});

test('no kind legend when no agent is on screen', () => {
  const { carnet } = withSession();
  const lines = renderStatus(carnet.status.view({ session: SESSION })).split('\n');
  expect(lines.at(-2)).toBe('');
});
