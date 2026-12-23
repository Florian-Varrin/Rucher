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
      'Waiting on supervisor',
      '  1. 👀 [pl] setParent fix (develop)  validate · plan — review, name branch',
      '',
      'No job',
      '  👀 [pl] setParent fix (develop)  validate · plan — review, name branch',
      '  ⏳ [pl] Step 13 — bricks moved to sidebar',
      '',
      '[pl] plan',
      '⚙️ main working · ⏸ waiting on supervisor · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · 🚧 blocked · ⏳ running',
    ].join('\n'),
  );
});

test('renderStatus without table and with empty sections', () => {
  const { carnet } = withSession();
  const view = carnet.status.view({ session: SESSION });
  expect(renderStatus(view)).toContain('Waiting on supervisor\n  nothing\n\n⚙️');
  expect(renderStatus(view)).toContain('Main\n  idle\n\nWaiting on supervisor');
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
  expect(mainLine(carnet)).toBe('  ⏸ waiting on supervisor');
  carnet.table.set(SESSION, { text: 'cart applied, test next', status: 'test' });
  expect(mainLine(carnet)).toBe('  ⏸ cart applied, test next (waiting on supervisor)');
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

test('an agent named on the Main line leaves Waiting on supervisor until the line moves on', () => {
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
