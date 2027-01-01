import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { type Fixture, git, makeFixture, put, SESSION as SERVED } from './apply-fixture.ts';
import {
  baselineJobMoves,
  createWorkspace,
  jobBlocks,
  recordJobMoves,
  openWorkspaceCarnet,
  prepareServerNew,
} from '../src/index.ts';
import { takeMainContext } from '../src/main-context.ts';
import { resolvePlan } from '../src/plan-check.ts';
import { startReadySteps } from '../src/scheduler.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

const step = (id: string, title: string) => ({
  id,
  title,
  kind: 'research',
  brief: { goal: 'g', why: 'w', done: 'd' },
});

const request = (steps: unknown[]) => ({
  title: 'Export CSV',
  steps,
  handover: { words: 'do it', source: 'message' as const },
});

function server() {
  const root = tempDirectory('job-start-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: `${root}/rucher`,
    CLAUDE_CONFIG_DIR: `${root}/claude`,
  };
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [] }), { env });
  const { session } = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: session.id, root };
}

const host = {};

const fixtures: Fixture[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const fixture of fixtures.splice(0)) fixture.dispose();
});

test('steps are refused with the messages of a plan, and no job opens', () => {
  const { carnet, session } = server();
  const { result } = carnet.jobs.start(session, request([{ ...step('s1', 'alpha'), deps: ['x'] }]));
  expect(result).toMatchObject({
    problems: [{ step: 's1', field: 'deps.0', message: 'there is no step x', fix: 'remove it' }],
  });
  expect(carnet.jobs.start(session, request([{ id: 'a' }])).result).toHaveProperty('problems');
  expect(carnet.jobs.list(session)).toEqual([]);
});

test('steps that need a repository open no job in a workspace without one', () => {
  const { carnet, session } = server();
  const steps = [{ ...step('s1', 'alpha'), kind: 'implement' }, step('s2', 'bravo')];
  expect(() => carnet.jobs.start(session, request(steps))).toThrow(
    /no repository, and step s1 works in one\. .*rucher ws add .*then start the job again/,
  );
  expect(carnet.jobs.list(session)).toEqual([]);
});

test('one step is led by the session, told when it is done and at the end', () => {
  const { carnet, session, root } = server();
  const first = carnet.jobs.start(session, request([step('s1', 'alpha')]));
  expect(first.result).toMatchObject({ job: 1, lead: 'session' });
  expect(first.effects).toEqual([]);
  expect(carnet.jobs.require(session, 1).handover).toEqual({ words: 'do it', source: 'message' });
  // The answer told the launch.
  expect(takeMainContext(carnet, session, 'message')).toBeUndefined();

  const again = carnet.jobs.start(session, request([step('s1', 'alpha')]));
  expect(again.result).toMatchObject({ job: 1 });
  expect(again.text).toContain('is open with these steps already');
  expect(carnet.jobs.list(session)).toHaveLength(1);

  startReadySteps(carnet, session, host);
  expect(takeMainContext(carnet, session, 'message')).toBeUndefined();
  const [agent] = carnet.agents.list(session);
  carnet.agents.finishWith(session, agent!.name, { reportPath: `${root}/alpha.md` });
  carnet.agents.drop(session, agent!.name);
  expect(takeMainContext(carnet, session, 'message')!.lines).toEqual([
    'job 1 "Export CSV" · s1 "alpha" done',
    'job 1 "Export CSV" ended · 1 of 1 step done · nothing open',
  ]);
  expect(takeMainContext(carnet, session, 'message')).toBeUndefined();
});

test('a session in a terminal is told it needs the server', () => {
  const { carnet } = withSession();
  expect(() => carnet.jobs.start(SESSION, request([step('s1', 'alpha')]))).toThrow(
    'needs the Rucher server',
  );
});

const ids = (count: number) => Array.from({ length: count }, (_, at) => `s${at + 1}`);

function open(steps: string[], start = true) {
  const made = server();
  made.carnet.jobs.start(made.session, request(steps.map((id) => step(id, id))));
  if (start) startReadySteps(made.carnet, made.session, host);
  const { carnet, session, root } = made;
  const read = () => takeMainContext(carnet, session, 'message')?.lines ?? [];
  const handIn = (name: string) =>
    carnet.agents.finishWith(session, name, { reportPath: `${root}/${name}.md` });
  const applied = (name: string, type: 'applied' | 'committed' | 'unapplied') => {
    carnet.agents.update(session, name, { status: type === 'unapplied' ? 'apply' : 'test' });
    carnet.events.log(session, { type, agent: name });
    takenIn(name, type);
  };
  // The line the server queues with each.
  const takenIn = (name: string, state: string) => {
    const agent = carnet.agents.require(session, name);
    carnet.mainContext.enqueue(session, {
      kind: 'apply.moved',
      agentId: agent.id,
      data: { name, state },
    });
  };
  return { ...made, read, handIn, applied };
}

test('results past the limit wait for the next delivery, the summary included', () => {
  const s = open(ids(12));
  for (const id of ids(12)) {
    s.handIn(id);
    s.carnet.agents.drop(s.session, id);
  }
  const first = s.read();
  expect(first).toHaveLength(10);
  expect(first.at(-1)).toContain('· s10 "s10" done');
  expect(s.read()).toEqual([
    'job 1 "Export CSV" · s11 "s11" done',
    'job 1 "Export CSV" · s12 "s12" done',
    'job 1 "Export CSV" ended · 12 of 12 steps done · nothing open',
  ]);
  expect(s.read()).toEqual([]);
});

test('what was told of an apply is corrected once it no longer stands', () => {
  const s = open(['s1']);
  s.handIn('s1');
  s.applied('s1', 'applied');
  expect(s.read()).toEqual([
    'job 1 "Export CSV" · s1 "s1" done · applied',
    'job 1 "Export CSV" ended · 1 of 1 step done · applied, not committed: s1 · nothing open',
  ]);
  s.applied('s1', 'unapplied');
  expect(s.read()).toEqual([
    'agent s1 apply taken back',
    'job 1 "Export CSV" · s1 "s1" no longer done · not applied',
  ]);
  s.applied('s1', 'applied');
  expect(s.read()).toEqual([
    'job 1 "Export CSV" · s1 "s1" done · applied',
    'job 1 "Export CSV" ended · 1 of 1 step done · applied, not committed: s1 · nothing open',
  ]);
  s.applied('s1', 'committed');
  expect(s.read()).toEqual([
    'job 1 "Export CSV" · s1 "s1" done · committed',
    'job 1 "Export CSV" ended · 1 of 1 step done · committed: s1 · nothing open',
  ]);
});

test('committing one of two applied agents is told', () => {
  const s = open(['s1', 's2']);
  for (const id of ['s1', 's2']) {
    s.handIn(id);
    s.applied(id, 'applied');
  }
  s.read();
  s.applied('s1', 'committed');
  expect(s.read()).toEqual([
    'job 1 "Export CSV" · s1 "s1" done · committed',
    'job 1 "Export CSV" ended · 2 of 2 steps done · applied, not committed: s2 · committed: s1 · nothing open',
  ]);
});

test('work taken back and dropped is never told as applied', () => {
  const s = open(['s1']);
  s.handIn('s1');
  s.applied('s1', 'applied');
  s.applied('s1', 'unapplied');
  s.carnet.agents.drop(s.session, 's1');
  const read = s.read().filter((line) => line.startsWith('job '));
  expect(read).toHaveLength(2);
  expect(read.join('\n')).not.toMatch(/· applied/);
});

test('an agent carried on to a second step does not show the first one’s commit for it', () => {
  const s = open(['s1', 's2']);
  s.handIn('s1');
  s.applied('s1', 'committed');
  const agent = s.carnet.agents.require(s.session, 's1');
  s.carnet.events.log(s.session, { type: 'promoted', agent: 's1' });
  s.carnet.steps.bind(1, 's2', agent.id);
  s.applied('s1', 'applied');
  expect(s.read().filter((line) => line.startsWith('job '))).toContain(
    'job 1 "Export CSV" · s1 "s1" done · committed',
  );
});

test('a skipped review is not told as done with its loop', () => {
  const s = server();
  const review = { ...step('r1', 'check'), kind: 'review', target: 's1', loop: { back: 's1' } };
  s.carnet.jobs.start(s.session, request([step('s1', 'alpha'), review]));
  startReadySteps(s.carnet, s.session, host);
  s.carnet.steps.skip(s.session, 1, 'r1');
  s.carnet.agents.finishWith(s.session, 'alpha', { reportPath: `${s.root}/a.md` });
  s.carnet.agents.drop(s.session, 'alpha');
  expect(takeMainContext(s.carnet, s.session, 'message')!.lines).toContain(
    'job 1 "Export CSV" · s1 "alpha" done · r1 skipped',
  );
});

test('a title names one open job, and is not a number', () => {
  const { carnet, session } = server();
  const start = (title: string, goal: string) =>
    carnet.jobs.start(session, {
      ...request([{ ...step('s1', 'alpha'), brief: { goal, why: 'w', done: 'd' } }]),
      title,
    });
  start('Export CSV', 'g');
  expect(start('export csv', 'g').result).toMatchObject({ job: 1, title: 'Export CSV' });
  expect(() => start('Export CSV', 'g!')).toThrow('Job 1 is already named "Export CSV"');
  expect(() => start('42', 'g')).toThrow('needs a word');
  expect(carnet.jobs.list(session)).toHaveLength(1);
});

test('a plan approved before job lines named their job is followed', () => {
  const s = server();
  const { carnet, session } = s;
  const block = `\`\`\`yaml\nsteps:\n  - ${JSON.stringify(step('s1', 'alpha'))}\n\`\`\`\n`;
  const job = carnet.jobs.open(session, 'Old').id;
  carnet.steps.setPlan(session, job, -job, resolvePlan(carnet, session, block).steps);
  carnet.steps.confirm(session, job, ['s1']);
  startReadySteps(carnet, session, host);
  const agent = carnet.agents.require(session, 'alpha');
  carnet.mainContext.enqueue(session, {
    kind: 'plan.approved',
    agentId: agent.id,
    data: { name: 'alpha', steps: 1 },
  });
  carnet.agents.finishWith(session, 'alpha', { reportPath: `${s.root}/a.md` });
  carnet.agents.drop(session, 'alpha');
  expect(takeMainContext(carnet, session, 'message')!.lines).toContain(
    'job 1 "Old" · s1 "alpha" done',
  );
});

test('a step tells its start, once applied and once committed', () => {
  const s = open(['alpha', 'bravo'], false);
  baselineJobMoves(s.carnet, s.session);
  const told = () => recordJobMoves(s.carnet, s.session).events.map(({ text }) => text);
  s.carnet.agentLines.gesture(s.session, ['bravo'], { action: 'start', by: 'user' });
  startReadySteps(s.carnet, s.session, host);
  // `bravo` has a line of its own for its start.
  expect(told()).toEqual(['step alpha started · alpha']);
  s.handIn('alpha');
  told();
  s.applied('alpha', 'applied');
  expect(told()).toContain('step alpha applied');
  expect(told()).toEqual([]);
  s.applied('alpha', 'committed');
  expect(told()).toContain('step alpha committed');
});

test('a move and the look that found it are stored together or not at all', () => {
  const s = open(['alpha'], false);
  baselineJobMoves(s.carnet, s.session);
  startReadySteps(s.carnet, s.session, host);
  const keep = s.carnet.jobs.keepSeen;
  s.carnet.jobs.keepSeen = () => {
    throw new Error('killed');
  };
  expect(() => recordJobMoves(s.carnet, s.session)).toThrow('killed');
  expect(s.carnet.jobs.moves(s.session)).toEqual([]);
  s.carnet.jobs.keepSeen = keep;
  expect(recordJobMoves(s.carnet, s.session).events).toHaveLength(1);
  expect(recordJobMoves(s.carnet, s.session).events).toHaveLength(0);
  expect(s.carnet.jobs.moves(s.session)).toHaveLength(1);
});

test('a block holds the last 100 moves and says how many came before', () => {
  const s = open(['alpha', 'bravo']);
  for (let at = 1; at <= 130; at++) {
    s.carnet.jobs.move(s.session, { job: 1, step: 'alpha', text: `move ${at}` });
  }
  const block = jobBlocks(s.carnet, s.session).get(1)!;
  expect(block.earlier).toBe('30 earlier moves');
  const lines = block.groups.flatMap((group) => group.lines);
  expect(lines).toHaveLength(100);
  expect(lines[0]!.text).toBe('move 31');
});

test('a job with no stored move has no block, so its line stays as it was', () => {
  const s = open(['alpha', 'bravo']);
  s.handIn('alpha');
  s.carnet.agents.drop(s.session, 'alpha');
  baselineJobMoves(s.carnet, s.session);
  expect(recordJobMoves(s.carnet, s.session).events).toEqual([]);
  expect(jobBlocks(s.carnet, s.session).size).toBe(0);
});

describe('a job with a destination', () => {
  const NEW = { name: 'feature/cart', from: 'config' };
  const review = { ...step('r1', 'look'), kind: 'review', target: 'main:HEAD~1..HEAD' };
  const build = { ...step('s1', 'alpha'), kind: 'implement' };

  function withRepos(names: string[]) {
    const f = makeFixture(names, undefined, true);
    fixtures.push(f);
    git(f.repo, 'checkout', '-q', '-b', 'config');
    put(f.repo, 'config.txt', 'config\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'config');
    git(f.repo, 'checkout', '-q', 'main');
    return { f, carnet: f.store.workspace('shop') };
  }

  test('a range is checked where the job is to deliver', () => {
    const { carnet } = withRepos(['api']);
    expect(carnet.jobs.start(SERVED, request([review])).result).toHaveProperty('problems');
    const started = carnet.jobs.start(SERVED, { ...request([review]), destination: NEW });
    expect(started.result).not.toHaveProperty('problems');
  });

  test('a step for a repo without the starting point is a plan problem', () => {
    const { carnet } = withRepos(['api', 'web']);
    const steps = [{ ...build, repos: ['web'] }];
    expect(carnet.jobs.start(SERVED, { ...request(steps), destination: NEW }).result).toMatchObject(
      {
        problems: [
          {
            step: 's1',
            field: 'repos',
            message: 'web has no commit named config',
            fix: 'name another repo, or create config in web',
          },
        ],
      },
    );
  });

  test('a locked destination delays the steps of its jobs only', () => {
    const { f, carnet } = withRepos(['api']);
    git(f.repo, 'branch', 'feature/cart', 'config');
    const folder = join(f.root, 'cart');
    git(f.repo, 'worktree', 'add', '-q', folder, 'feature/cart');
    const locks = vi.spyOn(carnet.applies, 'locks').mockReturnValue([{ repo: folder } as never]);
    const { result } = carnet.jobs.start(SERVED, request([build]));
    const aimed = (result as { job: number }).job;
    const starts = { [f.repo]: git(f.repo, 'rev-parse', 'config').trim() };
    carnet.jobs.update(SERVED, aimed, { destination: { name: 'feature/cart', starts } });
    carnet.jobs.start(SERVED, { ...request([build]), title: 'Plain' });
    const started = () => carnet.agents.list(SERVED).map((agent) => agent.job);

    startReadySteps(carnet, SERVED, host);
    expect(started()).toHaveLength(1);
    expect(started()).not.toContain(aimed);

    locks.mockReturnValue([]);
    startReadySteps(carnet, SERVED, host);
    expect(started()).toContain(aimed);
  });
});

test('a broken config with no last valid copy refuses a cold plan step and starts a fork', () => {
  const cold = server();
  cold.carnet.jobs.start(
    cold.session,
    request([
      {
        ...step('s1', 'alpha'),
        mode: 'cold',
        run: { harness: 'claude-code', model: 'sonnet' },
      },
    ]),
  );
  const fork = server();
  fork.carnet.jobs.start(
    fork.session,
    request([{ ...step('s1', 'plan'), kind: 'plan', mode: 'fork' }]),
  );
  for (const made of [cold, fork]) {
    const path = globalConfigPath(rucherPaths(made.carnet.env).config);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ atonomy: 'auto' }));
  }
  expect(() => cold.carnet.steps.start(cold.session, 1, 's1', host)).toThrow(
    /CONFIG_INVALID|atonomy/,
  );
  expect(cold.carnet.agents.list(cold.session)).toEqual([]);
  fork.carnet.steps.start(fork.session, 1, 's1', { ...host, forkUnavailable: null });
  expect(fork.carnet.agents.list(fork.session)).toMatchObject([{ kind: 'plan', context: 'fork' }]);
});
