import { type RucherError } from '@rucher/protocol';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { StartAgentInput } from '../src/index.ts';
import { SESSION, withSession } from './helpers.ts';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as RucherError).code;
  }
}

test('start, update, finish and drop follow the lifecycle and log events', () => {
  const { carnet } = withSession();
  const started = carnet.agents.start(SESSION, {
    name: 'banner',
    task: 'Add banner',
    kind: 'plan',
    providerData: { baseCommit: 'abc123' },
  });
  expect(started).toMatchObject({
    status: 'running',
    providerData: { baseCommit: 'abc123' },
    note: null,
  });

  const updated = carnet.agents.update(SESSION, 'banner', {
    status: 'running',
    note: 'see `src/x.ts` now',
  });
  expect(updated.note).toBe('see now');
  expect(carnet.agents.update(SESSION, 'banner', { status: 'running' }).note).toBe('see now');

  const finished = carnet.agents.finish(SESSION, 'banner', {
    reportPath: '/tmp/banner.md',
    hasQuestions: true,
  });
  expect(finished).toMatchObject({ status: 'answer', reportPath: '/tmp/banner.md', note: null });

  const moved = carnet.agents.update(SESSION, 'banner', {
    status: 'answer',
    reportPath: '/workspaces/shop/.rucher/reports/banner.md',
  });
  expect(moved.reportPath).toBe('/workspaces/shop/.rucher/reports/banner.md');
  expect(carnet.agents.update(SESSION, 'banner', { status: 'answer' }).reportPath).toBe(
    '/workspaces/shop/.rucher/reports/banner.md',
  );

  const dropped = carnet.agents.drop(SESSION, 'banner', 'superseded');
  expect(dropped.status).toBe('closed');
  expect(carnet.agents.list(SESSION)).toEqual([]);

  const events = carnet.events.read(SESSION);
  expect(events.map((event) => [event.type, event.agent, event.link ?? event.note])).toEqual([
    ['started', 'banner', 'Add banner'],
    ['finished', 'banner', '/tmp/banner.md'],
    ['dropped', 'banner', 'superseded'],
  ]);
});

test('finish picks the next status from the kind', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'build', task: 'b', kind: 'implement' });
  carnet.agents.update(SESSION, 'build', { status: 'apply' });
  const finish = (kind: string, hasQuestions: boolean) => {
    const name = `${kind.slice(0, 3)}x-${hasQuestions}`;
    const target = kind === 'review' ? 'build' : undefined;
    carnet.agents.start(SESSION, { name, task: name, kind, target });
    return carnet.agents.finish(SESSION, name, { reportPath: 'r.md', hasQuestions }).status;
  };
  expect(finish('research', false)).toBe('review');
  expect(finish('plan', false)).toBe('review');
  expect(finish('plan', true)).toBe('answer');
  expect(finish('implement', false)).toBe('apply');
  expect(finish('implement', true)).toBe('answer');
  expect(finish('review', false)).toBe('review');
});

test('an agent records its required kind, only a review takes a target, only an implement a worktree', () => {
  const { carnet } = withSession();
  expect(
    carnet.agents.start(SESSION, { name: 'look', task: 'look', kind: 'research' }),
  ).toMatchObject({ kind: 'research', promotedFrom: null, target: null });
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, { name: 'design', task: 'plan' } as unknown as StartAgentInput),
    ),
  ).toBe('INVALID_KIND');
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, {
        name: 'design',
        task: 'plan',
        kind: 'plan',
        isolatedSpace: '/wt/plan',
      }),
    ),
  ).toBe('INVALID_KIND');
  expect(
    carnet.agents.start(SESSION, {
      name: 'build',
      task: 'b',
      kind: 'implement',
      isolatedSpace: '/wt/build',
    }),
  ).toMatchObject({ kind: 'implement', isolatedSpace: '/wt/build' });
  expect(
    carnet.agents.start(SESSION, {
      name: 'check',
      task: 'c',
      kind: 'review',
      target: 'main:HEAD~2..',
    }),
  ).toMatchObject({ kind: 'review', target: 'main:HEAD~2..' });
  expect(
    codeOf(() => carnet.agents.start(SESSION, { name: 'r2', task: 'c', kind: 'review' })),
  ).toBe('INVALID_TARGET');
  expect(
    codeOf(() =>
      carnet.agents.start(SESSION, { name: 'i2', task: 'c', kind: 'implement', target: 'x' }),
    ),
  ).toBe('INVALID_TARGET');
});

test('an open name cannot be reused, a closed one can', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'banner', task: 'v1', kind: 'plan' });
  expect(
    codeOf(() => carnet.agents.start(SESSION, { name: 'banner', task: 'v2', kind: 'plan' })),
  ).toBe('AGENT_EXISTS');
  carnet.agents.drop(SESSION, 'banner');
  expect(carnet.agents.start(SESSION, { name: 'banner', task: 'v2', kind: 'plan' }).task).toBe(
    'v2',
  );
  expect(carnet.events.read(SESSION).filter((event) => event.type === 'started')).toHaveLength(2);
});

test('invalid statuses and unknown agents are rejected', () => {
  const { carnet } = withSession();
  expect(codeOf(() => carnet.agents.update(SESSION, 'ghost', { status: 'review' }))).toBe(
    'AGENT_NOT_FOUND',
  );
  carnet.agents.start(SESSION, { name: 'a', task: 't', kind: 'plan' });
  expect(codeOf(() => carnet.agents.update(SESSION, 'a', { status: 'closed' }))).toBe(
    'INVALID_STATUS',
  );
  expect(codeOf(() => carnet.agents.update(SESSION, 'a', { status: 'bogus' as never }))).toBe(
    'INVALID_STATUS',
  );
  expect(codeOf(() => carnet.events.log(SESSION, { type: 'bogus' as never }))).toBe(
    'INVALID_EVENT_TYPE',
  );
});

test('reorderQueue assigns positions to the named agents only', () => {
  const { carnet } = withSession();
  for (const name of ['a', 'b', 'c'])
    carnet.agents.start(SESSION, { name, task: name, kind: 'plan' });
  const agents = carnet.agents.reorderQueue(SESSION, ['c', 'a']);
  expect(agents.map((agent) => [agent.name, agent.queueOrder])).toEqual([
    ['a', 2],
    ['b', null],
    ['c', 1],
  ]);
});

test('compactions are counted, and never push the other events out of a read', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'dig', task: 'Dig', kind: 'research' });
  const compactions = Array.from({ length: 30 }, (_, i) => ({ uuid: `b${i}` }));
  carnet.events.compacted(agent, compactions);
  expect(carnet.events.compactions(agent.id)).toBe(30);
  expect(carnet.events.read(SESSION, 5).map((event) => event.type)).toContain('started');
});

test('a context warning is recorded once until the next compaction, and left out of reads', () => {
  const { carnet } = withSession();
  const agent = carnet.agents.start(SESSION, { name: 'dig', task: 'Dig', kind: 'research' });
  const other = carnet.agents.start(SESSION, { name: 'map', task: 'Map', kind: 'research' });
  expect(carnet.events.contextWarned(agent)).toBe(true);
  expect(carnet.events.contextWarned(agent)).toBe(false);
  expect(carnet.events.contextWarned(other)).toBe(true);
  carnet.events.compacted(agent, [{ uuid: 'b1' }]);
  expect(carnet.events.contextWarned(agent)).toBe(true);
  expect(carnet.events.contextWarned(other)).toBe(false);
  expect(carnet.events.read(SESSION, 20).map((event) => event.type)).toEqual([
    'started',
    'started',
  ]);
});

test("a view carries each agent's compaction count, closed ones included", () => {
  const { carnet } = withSession();
  const dig = carnet.agents.start(SESSION, { name: 'dig', task: 'Dig', kind: 'research' });
  const map = carnet.agents.start(SESSION, { name: 'map', task: 'Map', kind: 'research' });
  carnet.events.compacted(dig, [{ uuid: 'a' }, { uuid: 'b' }]);
  carnet.agents.drop(SESSION, 'dig');
  const views = carnet.status.agents(SESSION, [carnet.agents.byId(dig.id)!, map]);
  expect(views.map((view) => view.compactions)).toEqual([2, 0]);
  expect(carnet.status.agent(map).compactionsText).toBeNull();
});

test('the context hint shows on a running agent warned since its last compaction', () => {
  const { carnet } = withSession();
  const dig = carnet.agents.start(SESSION, { name: 'dig', task: 'Dig', kind: 'research' });
  const map = carnet.agents.start(SESSION, { name: 'map', task: 'Map', kind: 'research' });
  const hints = () =>
    carnet.agents.list(SESSION).map((agent) => carnet.status.agent(agent).contextHint);
  carnet.events.contextWarned(dig);
  const early = '2000-01-01T00:00:00.000Z';
  carnet.events.compacted(dig, [{ uuid: 'recorded-late', at: early }]);
  expect(hints()).toEqual([expect.stringMatching(/^Context nearly full/), null]);
  carnet.events.compacted(dig, [{ uuid: 'a' }]);
  expect(hints()).toEqual([null, null]);
  carnet.events.contextWarned(dig);
  carnet.events.contextWarned(map);
  carnet.agents.update(SESSION, 'dig', { status: 'review' });
  expect(hints()).toEqual([null, expect.any(String)]);
});

test('events.read returns the last N in chronological order', () => {
  const { carnet } = withSession();
  for (let index = 0; index < 5; index++)
    carnet.events.log(SESSION, { type: 'committed', commit: `c${index}` });
  expect(carnet.events.read(SESSION, 2).map((event) => event.commit)).toEqual(['c3', 'c4']);
});

test('events.read orders by time, so events inserted late with earlier times come first', () => {
  const { carnet } = withSession();
  carnet.events.log(SESSION, { type: 'tested', note: 'late' });
  carnet.db
    .prepare("INSERT INTO events (session, at, type, note) VALUES (?, ?, 'tested', 'moved')")
    .run(SESSION, '2026-10-30T09:00:00.000Z');
  expect(carnet.events.read(SESSION).map((event) => event.note)).toEqual(['moved', 'late']);
  expect(carnet.events.read(SESSION, 1).map((event) => event.note)).toEqual(['late']);
});

test('leaving running without a note clears the progress note', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'banner', task: 'Add banner', kind: 'plan' });
  carnet.agents.update(SESSION, 'banner', { status: 'running', note: 'checks' });
  expect(carnet.agents.update(SESSION, 'banner', { status: 'review' }).note).toBeNull();
  carnet.agents.update(SESSION, 'banner', { status: 'review', note: 'read part 2' });
  expect(carnet.agents.update(SESSION, 'banner', { status: 'test' }).note).toBe('read part 2');
});

test('a name holding a kind word is refused, since an agent keeps its name when promoted', () => {
  const { carnet } = withSession();
  const start = (name: string) => () =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'plan' });
  for (const name of ['mc493-plan', 'cache_rv', 'Review-auth', 'impl-guard', 'analyze-x', 'plan']) {
    expect(codeOf(start(name)), name).toBe('INVALID_NAME');
  }
  expect(() => start('mc493-plan')()).toThrow('like "mc493"');
  for (const name of ['planet-sync', 'reviewer-ui', 'anchor', 'impl2', 'rsvp-form', 'main-check']) {
    expect(codeOf(start(name)), name).toBeUndefined();
  }
});

test('a name holding a workspace kind name or abbr is refused', () => {
  const { carnet, root } = withSession();
  const directory = join(root, 'definition', 'kinds');
  mkdirSync(directory, { recursive: true });
  const fields =
    'mode: fork\naccess: read-only\nproduces: [report]\nsupervisor: [read]\nthen: [inject]';
  writeFileSync(join(directory, 'audit.md'), `---\nabbr: au\n${fields}\n---\n`);
  writeFileSync(join(directory, 'sec-audit.md'), `---\nabbr: sa\n${fields}\n---\n`);
  const start = (name: string) => () =>
    carnet.agents.start(SESSION, { name, task: 't', kind: 'plan' });
  for (const name of ['audit-cache', 'cache-au', 'fix-sec-audit-x', 'Cache.SA']) {
    expect(codeOf(start(name)), name).toBe('INVALID_NAME');
  }
  expect(() => start('fix-sec-audit-x')()).toThrow('"sec-audit"');
  expect(() => start('fix-sec-audit-x')()).toThrow('like "fix-x"');
  for (const name of ['auditor', 'sec-fix', 'aural']) {
    expect(codeOf(start(name)), name).toBeUndefined();
  }
});

test('modify sends an open agent back to work and journals the text; a closed one is refused', () => {
  const { carnet } = withSession();
  carnet.agents.start(SESSION, { name: 'banner', task: 't', kind: 'plan' });
  carnet.agents.finish(SESSION, 'banner', { reportPath: '/tmp/banner.md', hasQuestions: true });
  const modified = carnet.agents.modify(SESSION, 'banner', 'Use the `/api/banner` route instead');
  expect(modified.agent).toMatchObject({ status: 'running', note: null });
  expect(modified.effects).toEqual([]);
  expect(carnet.events.read(SESSION).at(-1)).toMatchObject({
    type: 'answered',
    agent: 'banner',
    note: 'Use the `/api/banner` route instead',
  });
  expect(codeOf(() => carnet.agents.modify(SESSION, 'banner', ''))).toBe('INVALID_INPUT');
  carnet.agents.drop(SESSION, 'banner');
  expect(codeOf(() => carnet.agents.modify(SESSION, 'banner', 'more'))).toBe('INVALID_STATUS');
});
