import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addChain, addJobSteps, updateJobStep } from '@rucher/carnet';
import { rucherPaths } from '@rucher/system';
import { describe, expect, test } from 'vite-plus/test';
import {
  chooseStepRun,
  createWorkspace,
  frozenStepRun,
  openWorkspaceCarnet,
  prepareServerNew,
} from '../src/index.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { pendingItems, pendingList } from '../src/pending.ts';
import { tempDirectory } from './helpers.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    stdio: 'ignore',
  });

const HOST = {
  forkUnavailable: null,
  permissions: [],
  models: [
    { id: 'opus', resolved: 'claude-opus-5-6' },
    { id: 'sonnet', resolved: 'claude-sonnet-5-6' },
  ],
  efforts: () => ['low' as const, 'medium' as const, 'high' as const],
};

const LATER_CONFIG = JSON.stringify({
  run: { default: { model: 'opus', effort: 'high' } },
  autonomy: { budget: { reviewRounds: 9 } },
});

const BRIEF = 'brief: { goal: g, why: w, done: d }';
const step = (fields: string) => `  - { ${fields}, title: t, ${BRIEF} }`;
const plan = (...steps: string[]) =>
  `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;

const S1 = step('id: s1, preset: build, repos: [shop-0]');
const S2 = step('id: s2, kind: checker, repos: [shop-0]');
const R1 = step('id: r1, kind: review, target: s1, loop: { back: s1 }');

function setup({ cold = false } = {}) {
  const root = tempDirectory('plan-approve-');
  const env: NodeJS.ProcessEnv = {
    RUCHER_HOME: join(root, 'rucher'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CLAUDE_CODE_TMPDIR: join(root, 'claude-tmp'),
  };
  const repo = join(root, 'shop-0');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'develop');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'first');
  const workspace = createWorkspace('shop', { env, repos: [repo] });
  const config = rucherPaths(env).config;
  const define = (folder: string, name: string, text: string) => {
    mkdirSync(join(config, folder), { recursive: true });
    writeFileSync(join(config, folder, `${name}.md`), text);
  };
  define(
    'presets',
    'build',
    '---\nname: build\nkind: implement\nrun: { model: sonnet }\n---\nCareful.\n',
  );
  define('kinds', 'checker', '---\nname: checker\nextends: research\n---\n');
  const carnet = openWorkspaceCarnet(workspace, { env });
  const session = prepareServerNew(carnet, {
    kind: 'active',
    name: 'cart',
    harness: 'claude-code',
    env,
  }).session.id;

  carnet.agents.create(session, {
    name: 'csv',
    task: 't',
    kind: 'plan',
    mission: 'Change nothing.',
    ...(cold ? { cold } : {}),
  });
  const reportPath = join(root, 'csv.md');
  const handIn = (content: string) => {
    writeFileSync(reportPath, content);
    carnet.agents.finishWith(session, 'csv', { reportPath });
  };
  const item = () => pendingItems(carnet, session, [], HOST).find(({ agent }) => agent === 'csv')!;
  const approval = () => item().options.find(({ id }) => id.startsWith('approve:'));
  const approve = (option = approval()!.id) =>
    carnet.supervisor.reply(session, { item: item().id, option }, HOST);
  const save = (content: string) =>
    carnet.plans.edit(session, 'csv', {
      content,
      base: carnet.plans.latest(carnet.agents.require(session, 'csv').id)!.n,
      author: 'supervisor',
      atWork: () => false,
    });
  const job = () => carnet.agents.require(session, 'csv').job!;
  const steps = () => carnet.steps.list(job());
  const frozen = () => carnet.steps.ofPlan(carnet.agents.require(session, 'csv').id);
  const reopen = () => openWorkspaceCarnet(workspace, { env });
  const view = () => carnet.status.session(carnet.sessions.require(session));
  const waiting = () => view().waiting.map(({ name }) => name);
  return {
    view,
    waiting,
    reportPath,
    carnet,
    session,
    config,
    define,
    handIn,
    item,
    approval,
    approve,
    save,
    job,
    steps,
    frozen,
    reopen,
  };
}

describe('approving the steps of a plan', () => {
  test('writes them once, each with what it was approved to run as', () => {
    const { carnet, session, handIn, item, approval, approve, frozen, reopen, job } = setup();
    handIn(plan(S1, S2, R1));
    expect(approval()).toMatchObject({ label: 'Approve the 3 steps', turn: false });
    expect(item().note).toContain('r1 sends back to s1 at most 3 times.');

    const id = item().id;
    const option = approval()!.id;
    const reply = approve();
    expect(reply.line).toMatchObject({ to: { type: 'server' }, state: 'done' });
    expect(reply.line!.text).toContain('r1 sends back to s1 at most 3 times.');
    expect(reply.toSession).toEqual([]);
    // Several steps: the job gets its orchestrator.
    expect(reply.effects).toEqual([{ type: 'launch', agent: expect.any(Number) }]);
    expect(reply.contexts).toMatchObject([{ kind: 'plan.approved' }]);

    expect(frozen().map(({ step }) => step)).toMatchObject([
      { id: 's1', kind: 'implement', mode: 'cold', level: 2, run: { model: 'sonnet' } },
      { id: 's2', kind: 'checker', run: { harness: 'claude-code' } },
      { id: 'r1', loop: { back: 's1', rounds: 3 } },
    ]);
    expect(frozen()[0]).toMatchObject({
      status: 'pending',
      preset: { name: 'build', text: 'Careful.' },
      kindDef: { name: 'implement' },
    });
    expect(pendingList(carnet, session, [], HOST).aside[0]!.text).toBe(
      'Plan approved: 3 steps in the job.',
    );

    expect(() => carnet.supervisor.reply(session, { item: id, option }, HOST)).toThrow(
      expect.objectContaining({ code: 'OPTION_NOT_OFFERED' }),
    );
    const again = reopen();
    expect(again.plans.approve(session, 'csv', 1, HOST).steps).toBe(3);
    expect(again.steps.list(job())).toHaveLength(3);
  });

  test('keeps them whatever is edited or deleted afterwards', () => {
    const { handIn, approve, define, config, steps, frozen } = setup();
    handIn(plan(S1, S2, R1));
    approve();
    const before = { steps: steps(), frozen: frozen() };

    define(
      'presets',
      'build',
      '---\nname: build\nkind: research\nrun: { model: opus }\n---\nFast.\n',
    );
    define('kinds', 'checker', '---\nname: checker\nextends: review\n---\nOther.\n');
    writeFileSync(join(config, 'config.json'), LATER_CONFIG);
    expect({ steps: steps(), frozen: frozen() }).toEqual(before);
    rmSync(join(config, 'presets'), { recursive: true });
    rmSync(join(config, 'kinds'), { recursive: true });
    expect({ steps: steps(), frozen: frozen() }).toEqual(before);
  });

  test('is refused on errors and on a plan changed since it was shown', () => {
    const { handIn, approval, approve, save, steps, carnet, session } = setup();
    handIn(plan(step('id: s1, kind: nope')));
    expect(() => approve()).toThrow('No kind named nope');
    expect(steps()).toEqual([]);

    save(plan(S1));
    const shown = approval()!.id;
    save(plan(S1, S2));
    expect(() => approve(shown)).toThrow(expect.objectContaining({ code: 'PLAN_CHANGED' }));
    expect(() => carnet.plans.approve(session, 'csv', 1, HOST)).toThrow(
      expect.objectContaining({ code: 'PLAN_CHANGED' }),
    );
    expect(steps()).toEqual([]);
  });

  test('warns of steps that can run at once on one repo', () => {
    const { carnet, session, handIn, approve } = setup();
    const content = plan(S1, S2, R1);
    handIn(content);
    expect(carnet.plans.check(session, content, HOST).warnings).toMatchObject([
      { step: 's2', field: 'repos' },
    ]);
    expect(approve().line!.text).toContain('s2: can run at the same time as s1, on shop-0');
  });

  test('amends the steps not started, and refuses to touch a started one', () => {
    const { carnet, session, handIn, approve, save, steps, job } = setup();
    handIn(plan(S1, S2));
    approve();
    // What a step's start writes.
    updateJobStep(Reflect.get(carnet, 'ctx'), session, job(), 's1', { status: 'running' });
    const [first] = steps();
    expect(first).toMatchObject({ status: 'running' });
    expect(carnet.plans.show(session, 'csv', undefined, HOST).frozen).toBe(false);

    save(plan(S1.replace('title: t', 'title: other'), S2));
    expect(() => approve()).toThrow('Step s1 is running');
    save(plan(S2));
    expect(() => approve()).toThrow('Step s1 is running');

    const S3 = step('id: s3, kind: implement, deps: [s1]');
    save(plan(S1, S3));
    approve();
    expect(steps().map(({ step }) => step.id)).toEqual(['s1', 's3']);
    expect(steps()[0]).toEqual(first);
  });

  test('is not offered for a plan without a steps block', () => {
    const { handIn, approval, item, steps } = setup();
    handIn('## Plan\n\n1. Add it.\n2. Test it.\n');
    expect(approval()).toBeUndefined();
    expect(item().options.map(({ label }) => label)).toContain(
      'Implement the whole plan with one agent',
    );
    expect(steps()).toEqual([]);
  });
});

describe('an approved plan and what waits on the supervisor', () => {
  test('leaves it, still takes its gestures, and comes back with a new version', () => {
    const { carnet, session, handIn, approve, save, view, waiting, item } = setup();
    handIn(plan(S1, S2));
    expect(waiting()).toEqual(['csv']);
    approve();

    expect(waiting()).toEqual([]);
    expect(view()).toMatchObject({
      waitingCount: 0,
      running: [{ role: 'orchestrator' }],
      blocked: [],
    });
    expect(view().agents).toMatchObject([
      { name: 'csv', planApproved: true, action: 'plan approved' },
      { role: 'orchestrator' },
    ]);
    expect(view().agents[0]!.state).toBeUndefined();
    expect(view().jobs[0]!.agents).toEqual(['csv', expect.stringMatching(/^lead-/)]);
    expect(item()).toBeUndefined();
    const { aside, entries } = pendingList(carnet, session, [], HOST);
    expect(entries).toEqual([]);
    expect(aside.map(({ options }) => options.map(({ id }) => id))).toEqual([
      ['next:promote:implement', 'next:close'],
    ]);

    save(plan(S1));
    expect(waiting()).toEqual(['csv']);
    expect(view().agents[0]!.planApproved).toBeUndefined();
    approve();
    expect(waiting()).toEqual([]);

    carnet.supervisor.reply(session, { item: aside[0]!.id, option: 'next:close' }, HOST);
    expect(carnet.agents.require(session, 'csv').status).toBe('closed');
  });

  test('takes a message, and comes back when its agent asks again', () => {
    const { carnet, session, handIn, approve, waiting, view, reportPath } = setup();
    handIn(plan(S1));
    approve();
    const id = pendingList(carnet, session, [], HOST).aside[0]!.id;

    carnet.supervisor.reply(session, { item: id, text: 'Why sonnet?' }, HOST);
    expect(view().running.map(({ name }) => name)).toEqual(['csv']);
    handIn(plan(S1));
    expect(waiting()).toEqual([]);

    carnet.agents.modify(session, 'csv', 'Ask me.');
    carnet.agents.finishWith(session, 'csv', {
      reportPath,
      questions: [{ text: 'Which?', recommendation: 'sonnet' }],
    });
    expect(waiting()).toEqual(['csv']);
  });

  test('stays there for a plan without a steps block', () => {
    const { handIn, waiting, view, item } = setup();
    handIn('## Plan\n\n1. Add it.\n2. Test it.\n');
    expect(waiting()).toEqual(['csv']);
    expect(view().agents[0]!.planApproved).toBeUndefined();
    expect(item().text).toBe('Approve the plan?');
  });
});

describe('giving the whole plan to one agent', () => {
  const whole = (options: { id: string }[]) =>
    options.find(({ id }) => id === 'next:promote:implement')!;

  test('says how many steps it has, and takes them out of the job', () => {
    const { carnet, session, handIn, approve, steps } = setup();
    handIn(plan(S1, S2, R1));
    approve();
    const [approved] = pendingList(carnet, session, [], HOST).aside;
    const option = whole(approved!.options);
    expect(option).toMatchObject({ confirm: expect.stringContaining('all 3 steps') });

    carnet.supervisor.reply(session, { item: approved!.id, option: option.id }, HOST);
    expect(steps()).toEqual([]);
    const brief = renderBrief(carnet.brief(session, 'csv'));
    expect(brief).toContain('Now, as implement: carry out your plan.');
    expect(brief).not.toContain('Change nothing.');
  });

  test('hands a new agent the plan, not the mission of its author', () => {
    const { carnet, session, handIn } = setup({ cold: true });
    handIn(plan(S1));
    const { agent } = carnet.agents.promoteWith(session, 'csv', {
      kind: 'implement',
      cold: true,
      efforts: HOST.efforts,
      models: HOST.models,
    });
    expect(agent.name).not.toBe('csv');
    expect(carnet.agents.require(session, agent.name).mission).toBe(
      'Carry out the plan of csv, attached below.',
    );
    expect(renderBrief(carnet.brief(session, agent.name))).not.toContain('Change nothing.');
  });
});

// What a launch with a `then` writes in the job: the plan agent's own step, then the next.
function chained(made: ReturnType<typeof setup>) {
  const { carnet, session, job } = made;
  const agent = carnet.agents.require(session, 'csv');
  const brief = { goal: 'g', why: 'w', done: 'd' };
  addChain(
    Reflect.get(carnet, 'ctx'),
    job(),
    ([first, second]) => [
      { id: first!, title: 'Plan', kind: 'plan', brief },
      { id: second!, title: 'Build', kind: 'implement', deps: [first!], brief },
    ],
    2,
    agent.id,
  );
}

describe('a plan in a job that already holds steps', () => {
  const T1 = step('id: t1, kind: implement');
  const T2 = step('id: t2, kind: implement, deps: [t1]');

  test('takes the place of the chain steps not started, and says so', () => {
    const made = setup();
    chained(made);
    made.handIn(plan(T1, T2));
    expect(made.item().note).toContain("leaving the job with the launch's chain: implement.");
    expect(made.approve().line!.text).toContain("with the launch's chain: implement.");
    expect(made.steps().map(({ step }) => step.id)).toEqual(['then-1', 't1', 't2']);
  });

  test('leaves s1 and s2 to the plan of an agent launched with a then', () => {
    const made = setup();
    chained(made);
    made.handIn(plan(S1, S2));
    const agent = made.carnet.agents.require(made.session, 'csv');
    expect(made.carnet.plans.checkHandIn(agent, made.reportPath, HOST)!.problems).toBeUndefined();
    made.approve();
    expect(made.steps().map(({ step }) => step.id)).toEqual(['then-1', 's1', 's2']);
  });

  test('refuses the ids kept for a launch', () => {
    const { carnet, session } = setup();
    const content = plan(step('id: then-1, kind: implement'));
    expect(carnet.plans.check(session, content, HOST).problems).toMatchObject([
      {
        step: 'then-1',
        field: 'id',
        message: 'starts with then-, kept for the steps a launch writes',
      },
    ]);
  });

  test('has a clash with a chain stored as s1 told at hand-in, with what to rename', () => {
    const made = setup();
    const { carnet, session, job } = made;
    const ctx = Reflect.get(carnet, 'ctx');
    const brief = { goal: 'g', why: 'w', done: 'd' };
    addJobSteps(ctx, session, job(), [{ id: 's1', title: 'Plan', kind: 'plan', brief }]);
    updateJobStep(ctx, session, job(), 's1', {
      status: 'running',
      agentId: carnet.agents.require(session, 'csv').id,
    });
    made.handIn(plan(S1, S2));
    const agent = made.carnet.agents.require(made.session, 'csv');
    const checked = made.carnet.plans.checkHandIn(agent, made.reportPath, HOST);
    expect(checked!.problems).toEqual([
      {
        step: 's1',
        field: 'id',
        line: expect.any(Number),
        message: 'is already used in the job by the step of csv',
        fix: 'write id: s1-2, here and in the steps that name it',
      },
    ]);
  });

  test('has a clash with another plan of the job told to the later one', () => {
    const { carnet, session, handIn, job, reportPath, approve, config } = setup();
    handIn(plan(S1));
    carnet.agents.create(session, {
      name: 'api',
      task: 't',
      kind: 'plan',
      mission: 'm',
      job: job(),
    });
    const other = join(config, '..', 'api.md');
    writeFileSync(other, plan(S1));
    carnet.agents.finishWith(session, 'api', { reportPath: other });
    const check = (name: string, path: string) =>
      carnet.plans.checkHandIn(carnet.agents.require(session, name), path, HOST)!.problems;

    expect(check('csv', reportPath)).toBeUndefined();
    expect(check('api', other)).toMatchObject([
      { step: 's1', message: 'is already used in the job by the plan of csv' },
    ]);
    approve();
    expect(check('api', other)).toMatchObject([
      { step: 's1', message: 'is already used in the job by a implement step' },
    ]);
  });

  test('has no clash with a plan approved by a launch, which writes no step', () => {
    const { carnet, session, handIn, job, config } = setup();
    handIn(plan(S1));
    carnet.agents.create(session, {
      name: 'api',
      task: 't',
      kind: 'plan',
      mission: 'm',
      job: job(),
    });
    const other = join(config, '..', 'api.md');
    writeFileSync(other, plan(S1));
    carnet.agents.finishWith(session, 'api', { reportPath: other });
    const check = () =>
      carnet.plans.checkHandIn(carnet.agents.require(session, 'api'), other, HOST)!.problems;

    expect(check()).toMatchObject([{ step: 's1' }]);
    carnet.plans.freeze(carnet.agents.require(session, 'csv').id);
    expect(check()).toBeUndefined();
  });
});

describe('after the approval', () => {
  const amendedAfter = (remove: (made: ReturnType<typeof setup>) => void) => {
    const made = setup();
    made.handIn(plan(S1, S2));
    made.approve();
    updateJobStep(Reflect.get(made.carnet, 'ctx'), made.session, made.job(), 's1', {
      status: 'running',
    });
    remove(made);
    made.save(plan(S1, S2, step('id: s3, kind: implement')));
    return made;
  };
  const added = (made: ReturnType<typeof setup>, host = HOST) =>
    made.carnet.plans.approve(made.session, 'csv', 2, host).steps;

  test('amends with the preset or the kind of a kept step deleted', () => {
    expect(
      added(amendedAfter(({ config }) => rmSync(join(config, 'presets'), { recursive: true }))),
    ).toBe(3);
    expect(
      added(amendedAfter(({ config }) => rmSync(join(config, 'kinds'), { recursive: true }))),
    ).toBe(3);
  });

  test('amends with the model of a kept step no longer offered', () => {
    const host = { ...HOST, models: HOST.models.filter(({ id }) => id !== 'sonnet') };
    expect(
      added(
        amendedAfter(() => {}),
        host,
      ),
    ).toBe(3);
  });

  test('shows the plan as approved, with where its steps stand', () => {
    const made = amendedAfter(() => {});
    added(made);
    const { carnet, session, define, config } = made;
    define('presets', 'build', '---\nname: build\nkind: implement\nrun: { model: nope }\n---\n');
    writeFileSync(join(config, 'config.json'), LATER_CONFIG);
    const shown = carnet.plans.show(session, 'csv', undefined, HOST);
    expect(shown.problems).toBeUndefined();
    expect(shown.steps).toMatchObject([
      { step: { id: 's1' }, state: expect.not.stringMatching('ready'), level: 2 },
      { step: { id: 's2' }, state: 'ready' },
      { step: { id: 's3' } },
    ]);
    expect(shown.steps![0]!.runTag).toContain('sonnet');
    expect(shown.steps![1]!.runTag).toContain('default model');
  });

  test('keeps what was left to the harness, whatever the config says later', () => {
    const { carnet, session, config, handIn, approve, frozen } = setup();
    const content = step('id: s1, kind: implement, mode: cold');
    handIn(plan(content, R1));
    approve();
    writeFileSync(join(config, 'config.json'), LATER_CONFIG);
    const [held] = frozen();
    expect(chooseStepRun(carnet, session, held!.written, HOST)).toMatchObject({
      model: 'opus',
      effort: 'high',
    });
    expect(held!.left).toEqual(['model', 'effort']);
    const run = frozenStepRun(held!);
    expect([run.model, run.effort]).toEqual([undefined, undefined]);
  });

  test('says on an amendment the rounds a kept loop keeps', () => {
    const { handIn, approve, save, item, config, frozen } = setup();
    handIn(plan(S1, R1));
    approve();
    writeFileSync(join(config, 'config.json'), LATER_CONFIG);
    save(plan(S1, R1, S2));
    expect(item().note).toContain('r1 sends back to s1 at most 3 times.');
    approve();
    expect(frozen().find(({ step }) => step.id === 'r1')!.step.loop!.rounds).toBe(3);
  });
});
