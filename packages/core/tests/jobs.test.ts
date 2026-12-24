import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { createWorkspace, openWorkspaceCarnet, prepareServerNew } from '../src/index.ts';
import { TOOLS } from '../src/mcp/tools.ts';
import { SESSION, tempDirectory, withSession } from './helpers.ts';

function interactiveSession() {
  const { carnet, root } = withSession();
  return { carnet, session: SESSION, root };
}

function serverSession() {
  const root = tempDirectory('jobs-server-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
  };
  const repo = join(root, 'shop');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const carnet = openWorkspaceCarnet(createWorkspace('shop', { env, repos: [repo] }), { env });
  const started = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  });
  return { carnet, session: started.session.id, root };
}

describe.each([
  ['interactive', interactiveSession],
  ['server', serverSession],
])('jobs of a %s session', (_mode, open) => {
  function setup() {
    const { carnet, session, root } = open();
    const launch = (name: string, extra: Record<string, unknown> = {}) =>
      carnet.agents.create(session, {
        name,
        task: `${name} task`,
        kind: 'research',
        ...extra,
      }).agent;
    const done = (name: string) => {
      const path = join(root, `${name}.md`);
      writeFileSync(path, `# ${name}\n\n## For the main\n\nDone.\n`);
      carnet.agents.finish(session, name, { reportPath: path, hasQuestions: false });
    };
    const titles = () => carnet.jobs.list(session).map((job) => job.title);
    return { carnet, session, launch, done, titles };
  }

  test('a renamed job keeps its agents, and a title in use or unreadable is refused', () => {
    const { carnet, session, launch, titles } = setup();
    const first = launch('auth').job!;
    launch('video');
    const rename = (title: string) => carnet.jobs.rename(session, first, title);
    expect(() => rename('  ')).toThrow('needs its title');
    expect(() => rename('x'.repeat(41))).toThrow('at most 40');
    expect(() => rename('12')).toThrow('needs a word');
    expect(() => rename('video')).toThrow('already named');
    expect(rename('  Sign\n in ').title).toBe('Sign in');
    expect(rename('sign in').title).toBe('sign in');
    expect(launch('tokens', { job: 'Sign in' }).job).toBe(first);
    expect(titles()).toEqual(['sign in', 'Video']);
    expect(() => carnet.jobs.rename(session, 99, 'x')).toThrow('No job 99');
  });

  test('a rename is followed by an open proposal, and by the old name until the main reads it', () => {
    const { carnet, session, launch, titles } = setup();
    const first = launch('ttl').job!;
    const proposal = carnet.launchProposals.propose(session, {
      name: 'ttl-check',
      task: 'Check the ttl',
      kind: 'research',
      mission: 'Check the ttl',
      job: ' ttl ',
    });
    carnet.jobs.rename(session, first, 'Cart expiry');
    expect(carnet.launchProposals.require(session, proposal.id).fields!.job).toBe(first);
    expect(carnet.agents.create(session, { proposal: proposal.id } as never).agent.job).toBe(first);

    carnet.mainContext.enqueue(session, {
      kind: 'job.renamed',
      data: { job: first, from: 'Ttl', title: 'Cart expiry' },
    });
    expect(launch('again', { job: 'TTL' }).job).toBe(first);
    const late = carnet.launchProposals.propose(session, {
      name: 'ttl-late',
      task: 'Check the ttl again',
      kind: 'research',
      mission: 'Check the ttl again',
      job: 'ttl',
    });
    carnet.mainContext.deliver(session, 'tool');
    expect(carnet.agents.create(session, { proposal: late.id } as never).agent.job).toBe(first);
    expect(titles()).toEqual(['Cart expiry']);
  });

  test('an agent with nothing to follow opens a job titled with its name, made readable', () => {
    const { launch, titles } = setup();
    expect(launch('auth').job).not.toBeNull();
    launch('video-player');
    expect(titles()).toEqual(['Auth', 'Video player']);
  });

  test('a number takes that job of the session, else JOB_NOT_FOUND', () => {
    const { launch, titles } = setup();
    const { job } = launch('auth');
    expect(launch('cache', { job }).job).toBe(job);
    expect(() => launch('lost', { job: 99 })).toThrow(
      expect.objectContaining({ code: 'JOB_NOT_FOUND' }),
    );
    expect(titles()).toEqual(['Auth']);
  });

  test('a text of 40 characters at most titles the job, a longer one gives way to the name', () => {
    const { launch, titles } = setup();
    const short = 'x'.repeat(40);
    launch('auth', { job: short });
    launch('cart-cache', { job: 'Make the cart survive a restart of the server' });
    expect(titles()).toEqual([short, 'Cart cache']);
  });

  test('the name of an open job joins it, trimmed and case aside', () => {
    const { launch, titles } = setup();
    const { job } = launch('auth', { job: 'Check the toy README' });
    expect(launch('lines', { job: '  check the  toy readme ' }).job).toBe(job);
    expect(titles()).toEqual(['Check the toy README']);
  });

  test('a name made from an agent name is one to join too', () => {
    const { launch, titles } = setup();
    const { job } = launch('video-player');
    expect(launch('subtitles', { job: 'video player' }).job).toBe(job);
    expect(titles()).toEqual(['Video player']);
  });

  test('the name of an open job wins over the job of the agent it follows', () => {
    const { launch, done, titles } = setup();
    const other = launch('search', { job: 'Search' }).job;
    const { job } = launch('cart', { kind: 'implement', worktree: false, job: 'Cart' });
    done('cart');
    const review = { kind: 'review', target: 'cart', mission: 'go' };
    expect(launch('check', { ...review, job: 'search' }).job).toBe(other);
    expect(launch('again', { ...review, job: 'Unknown' }).job).toBe(job);
    expect(titles()).toEqual(['Search', 'Cart']);
  });

  test('the job it follows is kept when another bears the same name', () => {
    const { carnet, session, launch, done } = setup();
    const { job } = launch('cart', { kind: 'implement', worktree: false, job: 'Cart' });
    carnet.jobs.open(session, 'Cart');
    done('cart');
    const review = { kind: 'review', target: 'cart', mission: 'go', job: 'cart' };
    expect(launch('check', review).job).toBe(job);
  });

  test('a text of digits is a job number', () => {
    const { launch, titles } = setup();
    const { job } = launch('auth');
    expect(launch('cache', { job: ` ${job} ` }).job).toBe(job);
    expect(() => launch('lost', { job: '99' })).toThrow(
      expect.objectContaining({ code: 'JOB_NOT_FOUND' }),
    );
    expect(titles()).toEqual(['Auth']);
  });

  test('a closed job is not joined by its name', () => {
    const { carnet, session, launch, titles } = setup();
    const { job } = launch('auth', { job: 'Sign-in' });
    carnet.agents.drop(session, 'auth', 'obsolete');
    expect(launch('again', { job: 'Sign-in' }).job).not.toBe(job);
    expect(titles()).toEqual(['Sign-in', 'Sign-in']);
  });

  test('two long texts stay apart, under the names of their agents', () => {
    const { launch, titles } = setup();
    launch('auth', { job: 'Make the sign-in survive a restart of the server' });
    launch('cache', { job: 'Make the cart survive a restart of the server' });
    expect(titles()).toEqual(['Auth', 'Cache']);
  });

  test('a workflow run keeps the job of its first agent', () => {
    const { carnet, session, launch, done } = setup();
    const then = [{ kind: 'implement', via: 'spawn' }];
    const first = launch('auth', { then, job: 'Sign-in' });
    done('auth');
    const next = launch('login', {
      kind: undefined,
      workflowRun: first.workflowRun,
      worktree: false,
      job: 'Other',
      mission: 'go',
    });
    expect(next.job).toBe(first.job);
    expect(carnet.runs.get(first.workflowRun!)?.job).toBe(first.job);
    expect(carnet.jobs.list(session)).toHaveLength(1);
  });

  test('an agent follows the one it targets or takes a deliverable from, before a text', () => {
    const { launch, done, titles } = setup();
    const { job } = launch('cart', { kind: 'implement', worktree: false, job: 'Cart' });
    done('cart');
    expect(
      launch('check', { kind: 'review', target: 'cart', job: 'Other', mission: 'go' }).job,
    ).toBe(job);
    const attached = launch('next', {
      attachments: [{ type: 'deliverable', agent: 'cart', section: 'report' }],
    });
    expect(attached.job).toBe(job);
    expect(titles()).toEqual(['Cart']);
  });

  test('a promotion keeps the job, in place or as a new agent', () => {
    const { carnet, session, launch, done } = setup();
    const { job } = launch('auth', { kind: 'plan', job: 'Sign-in' });
    done('auth');
    const promoted = carnet.agents.promoteWith(session, 'auth', {
      kind: 'implement',
      cold: true,
      mission: 'build it',
      worktree: false,
    });
    expect(promoted.cold).toBe(true);
    expect(promoted.agent.job).toBe(job);
  });

  test('a follow-up keeps the job of a closed agent', () => {
    const { carnet, session, launch } = setup();
    const { job } = launch('cart', { kind: 'implement', worktree: false, job: 'Cart' });
    carnet.agents.drop(session, 'cart', 'obsolete');
    expect(carnet.jobs.require(session, job!).state).toBe('closed');
    expect(
      launch('next', {
        attachments: [{ type: 'deliverable', agent: 'cart', section: 'report' }],
      }).job,
    ).toBe(job);
    expect(carnet.jobs.require(session, job!).state).toBe('open');
  });

  test('a closed job number opens the job again and joins it', () => {
    const { carnet, session, launch, titles } = setup();
    const { job } = launch('auth', { job: 'Sign-in' });
    carnet.agents.drop(session, 'auth', 'obsolete');
    expect(launch('again', { job }).job).toBe(job);
    expect(carnet.jobs.require(session, job!).state).toBe('open');
    expect(titles()).toEqual(['Sign-in']);
  });

  test('a job closes with its last agent', () => {
    const { carnet, session, launch } = setup();
    launch('auth');
    carnet.agents.drop(session, 'auth', 'obsolete');
    expect(carnet.status.view({ session }).sessions[0]!.jobs).toEqual([]);
  });

  test('the status view lists the open jobs with their open and finished agents', () => {
    const { carnet, session, launch } = setup();
    const { job } = launch('auth', { job: 'Sign-in' });
    launch('cache', { job });
    carnet.agents.drop(session, 'auth', 'obsolete');
    const view = carnet.status.view({ session }).sessions[0]!;
    expect(view.jobs).toEqual([
      {
        id: job,
        title: 'Sign-in',
        owner: 'session',
        state: 'open',
        agents: ['cache'],
        finished: [{ name: 'auth', abbr: 'rs' }],
      },
    ]);
    expect(view.agents[0]!.job).toBe(job);
  });
});

test('a launch proposal carries its job to the launch, and refuses an unknown one', () => {
  const { carnet, session } = serverSession();
  const fields = { name: 'auth', task: 't', kind: 'research', job: 'Sign-in' };
  for (const job of [7, '7']) {
    expect(() => carnet.launchProposals.propose(session, { ...fields, job })).toThrow(/No job 7/);
  }
  const proposal = carnet.launchProposals.propose(session, fields);
  const { agent } = carnet.agents.create(session, { proposal: proposal.id });
  expect(carnet.jobs.require(session, agent.job!).title).toBe('Sign-in');
});

test('a launch proposal that names an open job keeps it once it is closed', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'auth', task: 't', kind: 'research' });
  const proposal = carnet.launchProposals.propose(session, {
    name: 'login',
    task: 't',
    kind: 'research',
    mission: 'm',
    job: 'auth',
  });
  carnet.agents.drop(session, 'auth', 'read');
  expect(carnet.jobs.require(session, agent.job!).state).toBe('closed');
  const launched = carnet.agents.create(session, { proposal: proposal.id }).agent;
  expect(launched.job).toBe(agent.job);
  expect(carnet.jobs.list(session).map((job) => job.state)).toEqual(['open']);
});

test('a launch proposal with a closed job number opens the job only at the launch', () => {
  const { carnet, session } = serverSession();
  const { agent } = carnet.agents.create(session, { name: 'auth', task: 't', kind: 'research' });
  carnet.agents.drop(session, 'auth', 'read');
  const proposal = carnet.launchProposals.propose(session, {
    name: 'login',
    task: 't',
    kind: 'research',
    mission: 'm',
    job: agent.job!,
  });
  expect(carnet.jobs.require(session, agent.job!).state).toBe('closed');
  const launched = carnet.agents.create(session, { proposal: proposal.id }).agent;
  expect(launched.job).toBe(agent.job);
  expect(carnet.jobs.require(session, agent.job!).state).toBe('open');
});

test('agent_start takes a job number or a name, and answers with both', () => {
  const { carnet } = withSession();
  const start = TOOLS.find((tool) => tool.name === 'agent_start')!;
  for (const [name, job] of [
    ['auth', 'Sign-in'],
    ['cache', 1],
    ['login', 'sign-in'],
  ] as const) {
    const args = start.schema.parse({ name, task: 't', kind: 'research', job });
    expect(start.run(carnet, SESSION, args).text).toContain('\nJob 1: Sign-in\n');
  }
  expect(carnet.jobs.list(SESSION).map((job) => job.title)).toEqual(['Sign-in']);
  expect(carnet.agents.get(SESSION, 'cache')?.job).toBe(1);
});
