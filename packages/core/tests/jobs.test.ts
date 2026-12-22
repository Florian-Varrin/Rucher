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

  test('an agent with nothing to follow opens a job titled with its task', () => {
    const { launch, titles } = setup();
    expect(launch('auth').job).not.toBeNull();
    launch('cache');
    expect(titles()).toEqual(['auth task', 'cache task']);
  });

  test('a number takes that job of the session, else JOB_NOT_FOUND', () => {
    const { launch, titles } = setup();
    const { job } = launch('auth');
    expect(launch('cache', { job }).job).toBe(job);
    expect(() => launch('lost', { job: 99 })).toThrow(
      expect.objectContaining({ code: 'JOB_NOT_FOUND' }),
    );
    expect(titles()).toEqual(['auth task']);
  });

  test('a text opens a job with that title', () => {
    const { launch, titles } = setup();
    launch('auth', { job: 'Sign-in' });
    expect(titles()).toEqual(['Sign-in']);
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
  expect(() => carnet.launchProposals.propose(session, { ...fields, job: 7 })).toThrow(/No job 7/);
  const proposal = carnet.launchProposals.propose(session, fields);
  const { agent } = carnet.agents.create(session, { proposal: proposal.id });
  expect(carnet.jobs.require(session, agent.job!).title).toBe('Sign-in');
});

test('agent_start takes a job number or an objective', () => {
  const { carnet } = withSession();
  const start = TOOLS.find((tool) => tool.name === 'agent_start')!;
  for (const [name, job] of [
    ['auth', 'Sign-in'],
    ['cache', 1],
  ] as const) {
    start.run(carnet, SESSION, start.schema.parse({ name, task: 't', kind: 'research', job }));
  }
  expect(carnet.jobs.list(SESSION).map((job) => job.title)).toEqual(['Sign-in']);
  expect(carnet.agents.get(SESSION, 'cache')?.job).toBe(1);
});
