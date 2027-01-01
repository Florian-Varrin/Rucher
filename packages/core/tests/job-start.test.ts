import { stringify } from 'yaml';
import { globalConfigPath } from '@rucher/config';
import { rucherPaths, worktreesDirectory } from '@rucher/system';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import {
  jobDestinationView,
  labelledRepo,
  proposalDestinationMark,
} from '../src/destination-views.ts';
import { enrichStatusView } from '../src/status/view.ts';
import { destinationOf, readFolders } from '../src/code/destination.ts';
import { toolsFor } from '../src/mcp/tools.ts';
import { nextOptions } from '../src/next-options.ts';
import { nextSteps } from '../src/next-steps.ts';
import { pendingItems } from '../src/pending.ts';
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

describe('the destination the session gives a job', () => {
  function served(names = ['api']) {
    const f = makeFixture(names, undefined, true);
    fixtures.push(f);
    git(f.repo, 'branch', 'develop');
    const carnet = f.store.workspace('shop');
    const call = (name: string, args: Record<string, unknown>) => {
      const tool = toolsFor('server').find((one) => one.name === name)!;
      return tool.run(carnet, SERVED, tool.schema.parse(args)).text;
    };
    const branches = (repo = f.repo) =>
      git(repo, 'branch', '--format=%(refname:short)').trim().split('\n');
    const destination = (job: number) => carnet.jobs.require(SERVED, job).destination;
    return { f, carnet, call, branches, destination };
  }
  const proposal = {
    name: 'cart',
    task: 'Plan the cart',
    kind: 'plan',
    mission: 'Plan.',
    destination: { name: 'feature/cart', from: 'develop' },
  };
  const launch = { ...proposal, task: 't' };
  const steps = [{ ...step('s1', 'alpha'), kind: 'implement' }];
  const start = {
    title: 'Export',
    steps,
    words: 'do it on a new branch',
    destination: proposal.destination,
  };

  test('job_start records it on the job and takes the branch', () => {
    const { carnet, call, branches, destination } = served();
    const text = call('job_start', start);
    expect(text).toContain('Destination: feature/cart · api · no folder yet');
    expect(destination(1)).toMatchObject({ name: 'feature/cart', from: 'develop' });
    expect(branches()).toContain('feature/cart');
    expect(call('job_start', start)).toContain('open with these steps already');
    expect(() =>
      call('job_start', { ...start, destination: { name: 'other', from: 'develop' } }),
    ).toThrow('already delivers to feature/cart');
    expect(() => call('job_destination', { job: 1 })).toThrow(
      'Job 1 has approved steps: it delivers to feature/cart to its end',
    );
    expect(carnet.jobs.list(SERVED)).toHaveLength(1);
  });

  test('a refused destination or step opens no job and makes no branch', () => {
    const { carnet, call, branches } = served(['api', 'web']);
    const placed = [{ ...steps[0], repos: ['api'] }];
    expect(() => call('job_start', { ...start, steps: placed })).toThrow(
      'name those of the destination',
    );
    const wrong = { ...start, steps: [{ ...placed[0], deps: ['x'] }] };
    expect(() => call('job_start', wrong)).toThrow('there is no step x');
    expect(carnet.jobs.list(SERVED)).toEqual([]);
    expect(branches()).not.toContain('feature/cart');
  });

  test('before approval it changes, and what was made for the former one goes', () => {
    const { f, call, branches, destination } = served();
    call('agent_create', launch);
    const text = call('job_destination', {
      job: 1,
      destination: { name: 'feature/basket', from: 'develop' },
    });
    expect(text).toContain('Destination: feature/basket');
    expect(text).toContain('Tell cart: started with the former one');
    expect(branches()).toContain('feature/basket');
    expect(branches()).not.toContain('feature/cart');

    git(f.repo, 'checkout', '-q', 'feature/basket');
    put(f.repo, 'new.txt', 'new\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'work');
    git(f.repo, 'checkout', '-q', 'main');
    const back = call('job_destination', { job: 1 });
    expect(back).toContain('Destination: none, the main folder');
    expect(back).toContain('kept feature/basket in api: it holds commits');
    expect(branches()).toContain('feature/basket');
    expect(destination(1)).toBeNull();
  });

  test("a branch of the user's stays, and a refused change keeps the former one", () => {
    const { call, branches, destination } = served();
    call('agent_create', launch);
    expect(() => call('job_destination', { job: 1, destination: { name: 'gone' } })).toThrow(
      'has no branch gone',
    );
    expect(destination(1)).toMatchObject({ name: 'feature/cart' });
    expect(branches()).toContain('feature/cart');
    call('job_destination', { job: 1, destination: { name: 'develop' } });
    call('job_destination', { job: 1 });
    expect(branches()).toContain('develop');
    expect(branches()).not.toContain('feature/cart');
  });

  test('a folder an agent at work reads stays, with its branch', () => {
    const { carnet, call, branches, destination } = served();
    call('agent_create', launch);
    const held = destinationOf({ destination: destination(1)! })!;
    const [read] = readFolders(carnet, SERVED, 1, held);
    const text = call('job_destination', { job: 1 });
    expect(text).toContain(`kept feature/cart in api and ${read!.path}: cart at work there`);
    expect(branches()).toContain('feature/cart');
    expect(existsSync(read!.path)).toBe(true);
  });

  test('a folder left in a bisect of the branch stays, with its branch', () => {
    const { carnet, call, branches, destination } = served();
    call('agent_create', launch);
    const held = destinationOf({ destination: destination(1)! })!;
    const folder = readFolders(carnet, SERVED, 1, held)[0]!.path;
    git(folder, 'bisect', 'start');
    git(folder, 'checkout', '-q', '--detach');
    carnet.db.prepare("UPDATE agents SET status = 'review'").run();
    expect(call('job_destination', { job: 1 })).toContain(
      `kept feature/cart in api and ${folder}: a bisect under way`,
    );
    expect(branches()).toContain('feature/cart');
    expect(existsSync(folder)).toBe(true);
  });

  test('the note says where a branch is already checked out', () => {
    const { f, carnet, call } = served();
    const folder = join(f.root, 'cart');
    git(f.repo, 'worktree', 'add', '-q', '-b', 'feature/cart', folder, 'develop');
    call('agent_create', { ...launch, destination: { name: 'feature/cart' } });
    expect(jobDestinationView(carnet, SERVED, 1)).toEqual({
      label: 'feature/cart',
      place: `api · ${folder}`,
      note: `feature/cart is already checked out in ${folder}: the work lands there`,
    });
    expect(call('job_destination', { job: 1, destination: { name: 'main' } })).toContain(
      'main is already checked out in the main folder of api',
    );
    expect(git(f.repo, 'branch', '--list', 'feature/cart')).toContain('feature/cart');
  });

  test('a proposal takes the branch at launch, and it and a plan show it while waiting', () => {
    const { f, carnet, call, branches } = served();
    call('launch_propose', proposal);
    expect(branches()).not.toContain('feature/cart');
    const waiting = () => pendingItems(carnet, SERVED, []);
    expect(waiting()).toMatchObject([
      { type: 'proposal', destination: { label: 'feature/cart', place: 'from develop' } },
    ]);
    expect(waiting()[0]!.destination).not.toHaveProperty('note');
    call('launch_propose', { ...proposal, name: 'here', destination: { name: 'main' } });
    expect(waiting().find((item) => item.title?.includes('here'))!.destination).toEqual({
      label: 'main',
      note: 'main is already checked out in the main folder of api: the work lands there',
    });
    const { agent } = carnet.agents.create(SERVED, {
      name: 'cart',
      task: 't',
      kind: 'plan',
      mission: 'm',
      proposal: 1,
    });
    expect(branches()).toContain('feature/cart');
    const report = join(f.root, 'plan.md');
    writeFileSync(report, '## Plan\n\n1. Add it.\n');
    carnet.agents.finishWith(SERVED, agent.name, { reportPath: report });
    expect(waiting().filter((item) => item.type === 'plan')).toMatchObject([
      { type: 'plan', destination: { label: 'feature/cart', place: 'api · no folder yet' } },
    ]);
  });

  test('a worktree in the job locks it', () => {
    const { call } = served();
    call('agent_create', {
      name: 'builder',
      task: 't',
      kind: 'implement',
      mission: 'm',
    });
    expect(() => call('job_destination', { job: 1, destination: proposal.destination })).toThrow(
      'builder already works for the main checkout in this job',
    );
  });

  test("a job's view and a queued apply's repo show it", async () => {
    const { f, carnet, call } = served();
    call('agent_create', { ...launch, name: 'builder', kind: 'implement' });
    const { sessions } = enrichStatusView(carnet.status.view({ all: true }), {
      compact: false,
      destination: (session, job) => jobDestinationView(carnet, session, job),
    });
    expect(sessions[0]!.jobs).toMatchObject([
      { destination: { label: 'feature/cart', place: 'api · its own worktree' } },
    ]);
    put(carnet.agents.require(SERVED, 'builder').isolatedSpace!, 'built.txt', 'built\n');
    await f.queue('builder');
    const [repo] = carnet.applies.status();
    expect(repo!.queue).toHaveLength(1);
    expect(labelledRepo(carnet, repo!).label).toBe('api on feature/cart');
  });

  test('handed over to the terminal, its apply steps name the folder', () => {
    const { f, carnet, call } = served();
    call('agent_create', { ...launch, name: 'builder', kind: 'implement' });
    const report = join(f.root, 'builder.md');
    writeFileSync(report, '## Done\n\n- built\n\n## Commit message\n\nBuild it\n');
    put(carnet.agents.require(SERVED, 'builder').isolatedSpace!, 'built.txt', 'built\n');
    carnet.agents.finishWith(SERVED, 'builder', { reportPath: report });
    const row = carnet.sessions.require(SERVED);
    vi.spyOn(carnet.sessions, 'get').mockReturnValue({ ...row, mode: 'interactive' });
    const text = nextSteps(carnet, SERVED, carnet.agents.require(SERVED, 'builder'))!;
    const folder = join(worktreesDirectory(carnet.workspace!), 'branches', 'api-feature-cart-');
    expect(text).toContain('This job delivers to branch feature/cart: apply, test and commit in ');
    expect(text).toContain(folder);
    expect(text).not.toContain('into the main repo');
  });

  const HOST = { forkUnavailable: null, permissions: [] };

  test('an approval of a card whose destination has changed since is refused', () => {
    const { f, carnet, call } = served();
    call('agent_create', launch);
    const report = join(f.root, 'plan.md');
    const block = stringify({ steps });
    writeFileSync(report, `## Plan\n\n\`\`\`yaml\n${block}\`\`\`\n`);
    carnet.agents.finishWith(SERVED, 'cart', { reportPath: report });
    const card = () => pendingItems(carnet, SERVED, [], HOST)[0]!;
    const approve = () => card().options.find(({ id }) => id.startsWith('approve:'))!.id;
    const item = card().id;
    const shown = approve();
    const answer = (option: string) => carnet.supervisor.reply(SERVED, { item, option }, HOST);

    call('job_destination', { job: 1 });
    expect(() => answer(shown)).toThrow('Where the job delivers changed');
    const main = approve();
    call('job_destination', { job: 1, destination: proposal.destination });
    expect(() => answer(main)).toThrow('Where the job delivers changed');
    expect(carnet.steps.list(1)).toEqual([]);

    answer(approve());
    expect(carnet.steps.list(1)).toHaveLength(1);
  });

  test('a plan without steps approved from a stale card is refused', () => {
    const { f, carnet, call } = served();
    call('agent_create', launch);
    const report = join(f.root, 'plan.md');
    writeFileSync(report, '## Plan\n\n1. Add it.\n');
    carnet.agents.finishWith(SERVED, 'cart', { reportPath: report });
    const card = () => pendingItems(carnet, SERVED, [], HOST)[0]!;
    const promote = () => card().options.find(({ id }) => id.startsWith('next:promote:'))!.id;
    const item = card().id;
    const answer = (option: string) => carnet.supervisor.reply(SERVED, { item, option }, HOST);
    const shown = promote();
    const picked = nextOptions(carnet, SERVED, carnet.agents.require(SERVED, 'cart')).find(
      ({ type }) => type === 'promote',
    )!;

    call('job_destination', { job: 1 });
    expect(() => answer(shown)).toThrow('Where the job delivers changed');
    expect(() => carnet.agents.next(SERVED, 'cart', picked, undefined, HOST)).toThrow(
      'Where the job delivers changed',
    );
    expect(carnet.agents.require(SERVED, 'cart').kind).toBe('plan');

    answer(promote());
    expect(carnet.agents.require(SERVED, 'cart').kind).toBe('implement');
  });

  test('a proposal into a job shows its destination, and one that changed since is refused', () => {
    const { carnet, call } = served();
    call('agent_create', launch);
    call('launch_propose', {
      name: 'notes',
      task: 'Read the notes',
      kind: 'research',
      mission: 'Read.',
      job: 1,
    });
    const card = () => pendingItems(carnet, SERVED, []).find(({ type }) => type === 'proposal')!;
    expect(card().destination).toMatchObject({ label: 'feature/cart' });
    const version = () =>
      enrichStatusView(carnet.status.view({ all: true }), {
        compact: false,
        destinationMark: (session, fields) => proposalDestinationMark(carnet, session, fields),
      }).sessions[0]!.proposals[0]!.version;
    const read = version();
    const start = (proposalVersion: string | undefined) =>
      carnet.agents.create(SERVED, { name: 'notes', task: 't', proposal: 1, proposalVersion });

    call('job_destination', { job: 1 });
    expect(card().destination).toBeUndefined();
    expect(() => start(read)).toThrow('or where its job delivers');
    start(version());
    expect(carnet.agents.get(SERVED, 'notes')?.job).toBe(1);
  });

  test('a start it was not at is refused, whether the job took the branch or not', () => {
    const { f, carnet, call, destination } = served();
    git(f.repo, 'checkout', '-q', '-b', 'feat');
    put(f.repo, 'feat.txt', 'feat\n');
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-q', '-m', 'feat');
    git(f.repo, 'checkout', '-q', 'main');
    call('agent_create', { ...launch, destination: { name: 'feat' } });
    const at = (from: string) => () =>
      call('job_destination', { job: 1, destination: { name: 'feat', from } });
    expect(at('develop')).toThrow('already has a branch feat, which is not at develop');
    expect(at('nowhere')).toThrow('has no commit named nowhere');
    expect(at('feat')).not.toThrow();
    expect(destination(1)).not.toHaveProperty('from');
    expect(carnet.jobs.list(SERVED)).toHaveLength(1);
  });

  test('a job that fails to open leaves no branch', () => {
    const { carnet, call, branches } = served();
    vi.spyOn(carnet.steps, 'setPlan').mockImplementation(() => {
      throw new Error('no room left');
    });
    expect(() => call('job_start', start)).toThrow('no room left');
    expect(carnet.jobs.list(SERVED)).toEqual([]);
    expect(branches()).not.toContain('feature/cart');
  });

  test('a revision that leaves the destination out keeps it, and null drops it', () => {
    const { carnet, call } = served();
    call('launch_propose', proposal);
    const { destination: _, ...plain } = proposal;
    const stored = () => carnet.launchProposals.require(SERVED, 1).fields?.destination;
    call('launch_prepare', { ...plain, task: 'Plan it better', proposal: 1 });
    expect(stored()).toEqual(proposal.destination);
    call('launch_prepare', { ...plain, destination: null, proposal: 1 });
    expect(stored()).toBeUndefined();
  });

  test('launch_prepare keeps it on the proposal', () => {
    const { carnet, call } = served();
    carnet.launchProposals.request(SERVED, { instruction: 'Plan the cart' });
    call('launch_prepare', { ...proposal, proposal: 1 });
    expect(carnet.launchProposals.require(SERVED, 1).fields?.destination).toEqual(
      proposal.destination,
    );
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
