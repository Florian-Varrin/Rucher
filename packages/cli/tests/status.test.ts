import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { LEGEND } from '@rucher/core';
import { takeServerLock } from '@rucher/system';
import { renderStatusView, statusWatch } from '../src/commands/status.ts';
import { CliError } from '../src/session.ts';
import { makeCarnet, makeIo, SESSION } from './helpers.ts';

function seeded() {
  const made = makeCarnet();
  const { carnet } = made;
  carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'plan' });
  carnet.agents.start(SESSION, { name: 'dto', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'dto', { reportPath: 'r.md', hasQuestions: true });
  carnet.table.set(SESSION, { text: 'Step 1 — applying' });
  carnet.turn.start(SESSION);
  return made;
}

afterEach(() => vi.useRealTimers());

const fakeTicks = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

test('renders the default session as plain text without color', () => {
  const { carnet } = seeded();
  const text = renderStatusView(carnet, makeIo(), {});
  const lines = text.split('\n');
  expect(lines[0]).toMatch(/^\d\d:\d\d - 0360889d · test-workspace$/);
  expect(lines.slice(1)).toEqual([
    '',
    'Main cc',
    '  ⚙️ Step 1 — applying (main working)',
    '',
    'Waiting on you',
    '  1. ❓ [pl] dto cc  validate · questions',
    '',
    'No job',
    '  ⏳ [pl] banner cc',
    '  ❓ [pl] dto cc     validate · questions',
    '',
    '[pl] plan',
    '⚙️ main working · ⏸ waiting on you · ⚠ turn failed · 💬 discussing · ❓ answer · 👀 review · 📥 apply · 🧪 test · 🚧 blocked · ⏳ running',
  ]);
});

test('colors headers and the main working line when color is on', () => {
  const { carnet } = seeded();
  const text = renderStatusView(carnet, makeIo({ color: true }), {});
  expect(text).toContain('\x1b[1mWaiting on you\x1b[22m');
  expect(text).toContain('\x1b[33m  ⚙️ Step 1 — applying (main working)\x1b[39m');
});

test('a running agent warned about its context carries a muted hint until compacted or done', () => {
  const { carnet } = seeded();
  const banner = carnet.agents.require(SESSION, 'banner');
  const hint = ' · Context nearly full: the scope may be too wide, consider splitting it';
  const plain = () => renderStatusView(carnet, makeIo({ columns: 200 }), {});

  carnet.events.contextWarned(banner);
  expect(plain()).toContain(`  ⏳ [pl] banner cc${hint}\n`);
  expect(plain().split(hint)).toHaveLength(2);
  expect(renderStatusView(carnet, makeIo({ columns: 200, color: true }), {})).toContain(
    `banner \x1b[2mcc\x1b[22m\x1b[2m${hint}\x1b[22m`,
  );
  expect(renderStatusView(carnet, makeIo({ columns: 40, color: true }), {})).toContain(
    '\x1b[2m · Context nearly',
  );

  carnet.events.compacted(banner, [{ uuid: 'a' }]);
  expect(plain()).not.toContain(hint);
  carnet.events.contextWarned(banner);
  carnet.agents.finish(SESSION, 'banner', { reportPath: 'b.md', hasQuestions: false });
  expect(plain()).not.toContain(hint);
});

test('a narrow pane cuts the note before the context hint', () => {
  const { carnet } = seeded();
  const note = 'writing the status tests, then the GUI and docs';
  carnet.agents.update(SESSION, 'banner', { status: 'running', note });
  carnet.events.contextWarned(carnet.agents.require(SESSION, 'banner'));
  const line = (columns: number) =>
    renderStatusView(carnet, makeIo({ columns }), {})
      .split('\n')
      .find((candidate) => candidate.includes('⏳'))!;

  expect(line(80)).toBe(
    '  ⏳ [pl] banner cc — writing the status tests, then the … · Context nearly full…',
  );
  expect(Array.from(line(80))).toHaveLength(80);
  expect(line(100)).toContain(`${note} · Context nearly full`);
  expect(Array.from(line(100))).toHaveLength(100);
  expect(line(30)).toBe('  ⏳ [pl] banner cc — writing …');
  expect(renderStatusView(carnet, makeIo({ columns: 80, color: true }), {})).toContain(
    '\x1b[2m · Context nearly full…\x1b[22m',
  );
});

test('dims the kind tag so the agent name stands out', () => {
  const { carnet } = seeded();
  const text = renderStatusView(carnet, makeIo({ color: true }), {});
  expect(text).toContain('  ⏳ \x1b[2m[pl]\x1b[22m banner');
  expect(text).toContain('  1. ❓ \x1b[2m[pl]\x1b[22m dto');
});

test('a custom kind tag is dimmed too and named in the legend', () => {
  const { carnet, root } = seeded();
  const directory = join(root, 'definition', 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'deep-plan.md'), '---\nextends: plan\nabbr: dp2\n---\n');
  carnet.agents.start(SESSION, { name: 'cache', task: 't', kind: 'deep-plan' });
  const text = renderStatusView(carnet, makeIo({ color: true }), {});
  expect(text).toContain('  ⏳ \x1b[2m[dp2]\x1b[22m cache');
  expect(text).toContain('[dp2] deep-plan · [pl] plan');
});

test('dims the run tags of the agents and the main, and a narrow pane cuts the note first', () => {
  const { carnet } = seeded();
  carnet.sessions.recordRun(SESSION, { model: 'claude-opus-4-5', effort: 'high' });
  carnet.agents.recordRun(carnet.agents.require(SESSION, 'banner').id, {
    model: 'sonnet',
    effort: 'low',
  });
  carnet.agents.update(SESSION, 'banner', { status: 'running', note: 'reading the cache code' });
  const text = renderStatusView(carnet, makeIo({ color: true }), {});
  expect(text).toContain('\x1b[1mMain\x1b[22m \x1b[2mcc·opus-4-5·high\x1b[22m');
  expect(text).toContain('  ⏳ \x1b[2m[pl]\x1b[22m banner \x1b[2mcc·sonnet·low\x1b[22m — ');
  const narrow = renderStatusView(carnet, makeIo({ columns: 34 }), {}).split('\n');
  expect(narrow).toContain('  ⏳ [pl] banner cc·sonnet·low — r…');
});

test('leaves a kind tag cut by truncation plain', () => {
  const { carnet } = seeded();
  const text = renderStatusView(carnet, makeIo({ color: true, columns: 6 }), {});
  expect(text).not.toContain('\x1b[2m[a');
});

test('colors a failed turn red', () => {
  const { carnet } = seeded();
  carnet.turn.fail(SESSION);
  const text = renderStatusView(carnet, makeIo({ color: true }), {});
  expect(text).toContain('\x1b[31m  ⚠ Step 1 — applying (turn failed)\x1b[39m');
});

test('truncates lines to the terminal width', () => {
  const { carnet } = seeded();
  const text = renderStatusView(carnet, makeIo({ columns: 20 }), {});
  const lines = text.split('\n');
  expect(lines.slice(1, -1).every((line) => Array.from(line).length <= 20)).toBe(true);
  expect(text).toContain('  ⚙️ Step 1 — apply…');
  expect(lines.at(-1)).toContain('⏳ running');
});

test('--session accepts a name and rejects unknown refs with the known names', () => {
  const { carnet } = seeded();
  carnet.sessions.name(SESSION, 'banner-work');
  expect(renderStatusView(carnet, makeIo(), { session: 'banner-work' })).toContain(
    '⏳ [pl] banner',
  );
  try {
    renderStatusView(carnet, makeIo(), { session: 'nope' });
    expect.unreachable();
  } catch (error) {
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).hint).toBe('known sessions: banner-work');
  }
});

test('--all lists sessions with activity under a header, most recent first', () => {
  const { carnet, root } = seeded();
  carnet.sessions.upsertFromHook({ session_id: 'other', cwd: root, session_title: 'other-work' });
  carnet.agents.start('other', { name: 'x', task: 't', kind: 'plan' });
  carnet.sessions.upsertFromHook({ session_id: 'idle', cwd: root });
  const text = renderStatusView(carnet, makeIo(), { all: true });
  const headers = text
    .split('\n')
    .filter((line) => line.startsWith('other-work') || line.startsWith('0360889d'));
  expect(headers).toEqual(['other-work', '0360889d']);
  expect(text.split('\n')).not.toContain('idle');
});

test('--all shows the clock and the legend once, and a header on every block', () => {
  const { carnet, root } = seeded();
  carnet.sessions.upsertFromHook({ session_id: 'other', cwd: root, session_title: 'other-work' });
  carnet.agents.start('other', { name: 'x', task: 't', kind: 'plan' });
  const lines = renderStatusView(carnet, makeIo(), { all: true }).split('\n');
  expect(lines[0]).toMatch(/^\d\d:\d\d - test-workspace$/);
  expect(lines.filter((line) => /^\d\d:\d\d/.test(line))).toHaveLength(1);
  expect(lines.filter((line) => line === LEGEND)).toHaveLength(1);
  expect(lines.at(-1)).toBe(LEGEND);
  expect(lines.filter((line) => line === 'Waiting on you')).toHaveLength(2);
  const headers = lines.filter(
    (line, index) =>
      line !== '' &&
      (lines[index + 1] === 'Waiting on you' || lines[index + 1]?.startsWith('Main')),
  );
  expect(headers).toEqual(['other-work', '0360889d']);
});

test('watch repaints only on change and stops on abort', async () => {
  fakeTicks();
  const { carnet } = seeded();
  vi.spyOn(carnet, 'now').mockReturnValue(new Date('2026-10-31T15:41:10'));
  const io = makeIo();
  const controller = new AbortController();
  const done = statusWatch(carnet, io, { intervalMilliseconds: 5, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(30);
  const paints = io.output.filter((output) => output.startsWith('\x1b[H\x1b[2J')).length;
  expect(paints).toBe(1);
  carnet.agents.update(SESSION, 'banner', { status: 'running', note: 'moved' });
  await vi.advanceTimersByTimeAsync(30);
  expect(io.output.filter((output) => output.startsWith('\x1b[H\x1b[2J')).length).toBe(2);
  controller.abort();
  await done;
  expect(io.output.at(-1)).toBe('\x1b[?25h');
});

test('watch renders again only when the changes feed moves or the minute turns', async () => {
  fakeTicks();
  const { carnet } = seeded();
  const io = makeIo();
  const view = vi.spyOn(carnet.status, 'view');
  const clock = vi.spyOn(carnet, 'now').mockReturnValue(new Date('2026-10-31T15:41:10'));
  const tick = () => vi.advanceTimersByTimeAsync(40);
  const controller = new AbortController();
  const done = statusWatch(carnet, io, { intervalMilliseconds: 5, signal: controller.signal });
  await tick();
  expect(view).toHaveBeenCalledTimes(1);
  carnet.table.set(SESSION, { text: 'Step 2' });
  await tick();
  expect(view).toHaveBeenCalledTimes(2);
  clock.mockReturnValue(new Date('2026-10-31T15:42:00'));
  await tick();
  expect(view).toHaveBeenCalledTimes(3);
  controller.abort();
  await done;
});

test('the header names the workspace, never the cwd', () => {
  const { carnet, root } = seeded();
  mkdirSync(join(root, 'api', 'src', 'deep'), { recursive: true });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: join(root, 'api', 'src', 'deep'),
    source: 'resume',
  });
  expect(renderStatusView(carnet, makeIo(), {}).split('\n')[0]).toMatch(
    /^\d\d:\d\d - 0360889d · test-workspace$/,
  );
  const lines = renderStatusView(carnet, makeIo(), { all: true }).split('\n');
  expect(lines[0]).toMatch(/^\d\d:\d\d - test-workspace$/);
  expect(lines[2]).toBe('0360889d');
  expect(lines.join('\n')).not.toContain('api/src/deep');
});

test('the single view names its session and follows the default on every render', () => {
  const { carnet, root } = seeded();
  carnet.sessions.name(SESSION, 'shop-auth');
  expect(renderStatusView(carnet, makeIo(), {}).split('\n')[0]).toMatch(
    / - shop-auth · test-workspace$/,
  );
  carnet.sessions.upsertFromHook({ session_id: 'later', cwd: root, session_title: 'shop-cart' });
  const text = renderStatusView(carnet, makeIo(), {});
  expect(text.split('\n')[0]).toMatch(/^\d\d:\d\d - shop-cart · test-workspace$/);
  expect(text).not.toContain('banner');
});

test('an archived --session says so instead of showing stale data', () => {
  const { carnet } = seeded();
  carnet.sessions.name(SESSION, 'shop-auth');
  carnet.sessions.drop(SESSION);
  const lines = renderStatusView(carnet, makeIo(), { session: 'shop-auth' }).split('\n');
  expect(lines[0]).toMatch(/ - shop-auth · test-workspace$/);
  expect(lines.slice(1, 3)).toEqual(['', '  archived, see rucher sessions --all']);
});

test('--all --watch picks up a session that starts after the watch', async () => {
  fakeTicks();
  const { carnet, root } = seeded();
  const io = makeIo();
  const controller = new AbortController();
  const done = statusWatch(carnet, io, {
    all: true,
    intervalMilliseconds: 5,
    signal: controller.signal,
  });
  carnet.sessions.upsertFromHook({ session_id: 'later', cwd: root, session_title: 'shop-cart' });
  carnet.agents.start('later', { name: 'cart', task: 't', kind: 'plan' });
  await vi.advanceTimersByTimeAsync(30);
  controller.abort();
  await done;
  expect(io.output.join('')).toContain('shop-cart');
});

test('a narrow terminal cuts the workspace, never the clock or the session name', () => {
  const { carnet, root } = seeded();
  mkdirSync(join(root, 'api', 'src', 'deep'), { recursive: true });
  carnet.sessions.upsertFromHook({
    session_id: SESSION,
    cwd: join(root, 'api', 'src', 'deep'),
    source: 'resume',
    session_title: 'shop-auth',
  });
  expect(renderStatusView(carnet, makeIo({ columns: 24 }), {}).split('\n')[0]).toMatch(
    /^\d\d:\d\d - shop-auth · tes…$/,
  );
  expect(renderStatusView(carnet, makeIo({ columns: 10 }), {}).split('\n')[0]).toMatch(
    /^\d\d:\d\d - shop-auth$/,
  );
});

test('--kind keeps only the agents of that kind, also with --all', () => {
  const { carnet } = seeded();
  carnet.agents.start(SESSION, { name: 'scout', task: 't', kind: 'research' });
  const text = renderStatusView(carnet, makeIo(), { kind: 'research' });
  expect(text).toContain('⏳ [rs] scout');
  expect(text).not.toContain('banner');
  expect(text).not.toContain('dto');
  expect(renderStatusView(carnet, makeIo(), { all: true, kind: 'research' })).not.toContain(
    'banner',
  );
});

test('with a height, short content is padded so the legend holds the last rows', () => {
  const { carnet } = seeded();
  const lines = renderStatusView(carnet, makeIo({ columns: 200 }), { rows: 20 }).split('\n');
  expect(lines).toHaveLength(20);
  expect(lines.at(-1)).toBe(LEGEND);
  expect(lines.at(-2)).toBe('[pl] plan');
  expect(lines.at(-3)).toBe('');
});

test('with a height, tall content gives way above the legend, notes first', () => {
  const { carnet } = seeded();
  for (let index = 0; index < 8; index += 1) {
    carnet.agents.start(SESSION, { name: `run-${index}`, task: 't', kind: 'plan' });
  }
  const lines = renderStatusView(carnet, makeIo({ columns: 200 }), { rows: 16 }).split('\n');
  expect(lines).toHaveLength(16);
  expect(lines[0]).toMatch(/^\d\d:\d\d - /);
  expect(lines).toContain('  1. ❓ [pl] dto cc  validate · questions');
  expect(lines.some((line) => /^ {2}… \d+ more$/.test(line))).toBe(true);
  expect(lines.at(-1)).toBe(LEGEND);
});

test('a narrow pane wraps the legend at its separators and keeps it at the bottom', () => {
  const { carnet } = seeded();
  const lines = renderStatusView(carnet, makeIo({ columns: 40 }), { rows: 30 }).split('\n');
  expect(lines).toHaveLength(30);
  const legend = lines.slice(lines.findIndex((line) => line === '[pl] plan') + 1);
  expect(legend.join(' · ')).toBe(LEGEND);
  expect(legend.length).toBeGreaterThan(1);
});

test('without a height, the output is unchanged: no padding, legend on one line', () => {
  const { carnet } = seeded();
  const lines = renderStatusView(carnet, makeIo(), {}).split('\n');
  expect(lines.at(-1)).toBe(LEGEND);
  expect(lines.at(-3)).toBe('');
  expect(lines.at(-4)).toBe('  ❓ [pl] dto cc     validate · questions');
});

test('watch with a height ends its frame on the last row and repaints on resize', async () => {
  const { carnet } = seeded();
  const io = makeIo({ columns: 200, rows: 20 });
  const controller = new AbortController();
  let resize = () => {};
  let unsubscribed = false;
  const done = statusWatch(carnet, io, {
    intervalMilliseconds: 1000,
    signal: controller.signal,
    onResize: (listener) => {
      resize = listener;
      return () => {
        unsubscribed = true;
      };
    },
  });
  const frames = () => io.output.filter((output) => output.startsWith('\x1b[H\x1b[2J'));
  expect(frames()).toHaveLength(1);
  expect(frames()[0]?.endsWith(LEGEND)).toBe(true);
  io.rows = 24;
  resize();
  expect(frames()).toHaveLength(2);
  expect(frames()[1]?.split('\n')).toHaveLength(24);
  controller.abort();
  await done;
  expect(unsubscribed).toBe(true);
});

test('a short pane cuts the job blocks before the waiting list', () => {
  const { carnet } = makeCarnet();
  const job = carnet.jobs.open(SESSION, 'Checkout flow').id;
  for (const name of ['auth', 'cache']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'plan' });
    carnet.agents.finish(SESSION, name, { reportPath: `${name}.md`, hasQuestions: false });
  }
  for (const name of ['billing', 'cart', 'sso', 'webhook']) {
    carnet.agents.start(SESSION, { name, task: 't', kind: 'implement', job });
  }
  const text = renderStatusView(carnet, makeIo({ columns: 200 }), { session: SESSION, rows: 17 });
  expect(text).toContain('cache');
  expect(text).toContain('Job 1 · Checkout flow');
  expect(text).not.toContain('webhook');
});

test('small job blocks give way entirely before the waiting list', () => {
  const { carnet } = makeCarnet();
  const names = ['auth', 'cache', 'cart', 'login', 'sso'];
  for (const name of names) {
    const job = carnet.jobs.open(SESSION, `${name} flow`).id;
    carnet.agents.start(SESSION, { name, task: 't', kind: 'plan', job });
    carnet.agents.finish(SESSION, name, { reportPath: `${name}.md`, hasQuestions: false });
  }
  const text = renderStatusView(carnet, makeIo({ columns: 200 }), { session: SESSION, rows: 20 });
  const waiting = text.slice(text.indexOf('Waiting on you'), text.indexOf('Job 1'));
  for (const name of names) expect(waiting).toContain(name);
  expect(text).toContain('Job 1 · auth flow');
  expect(text).not.toContain('Job 2');
  expect(text).toContain('\n\n  … 4 more\n');
});

test('what a server session was to judge waits on you once no server runs', () => {
  const { carnet, root } = makeCarnet();
  const id = '7c1e0a52-4f0e-4a43-9d55-0b7f3f1f6a10';
  carnet.sessions.create({ id, kind: 'active', name: 'cart', cwd: root, interface: 'rucher' });
  carnet.sessions.attach(id, { kind: 'server' });
  const { id: job } = carnet.jobs.open(id, 'Carts');
  carnet.agents.start(id, { name: 'look', task: 't', kind: 'research', job });
  const reportPath = join(root, 'look.md');
  writeFileSync(reportPath, '## For the main\n\nDone.\n');
  carnet.agents.finishWith(id, 'look', { reportPath });
  const io = makeIo();
  const lock = takeServerLock(io.env);
  const view = () => renderStatusView(carnet, io, { session: 'cart' });
  expect(view()).toContain('→ session');
  if (!('release' in lock)) throw new Error('the lock is taken');
  lock.release();
  expect(view()).not.toContain('→ session');
  expect(view()).toMatch(/Waiting on you\n {2}1\. .*look/);
});
