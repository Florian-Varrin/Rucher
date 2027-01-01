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
import { checkPlan } from '../src/plan-check.ts';
import { startReadySteps } from '../src/scheduler.ts';
import { renderBrief } from '../src/mcp/brief.ts';
import { summarizeReport } from '../src/kinds.ts';
import { endedContext } from '../src/main-context.ts';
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
    workspace,
    env,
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

const TEXT_PLAN = '## Plan\n\n1. Add it.\n2. Test it.\n';
const WHOLE = 'Implement the whole plan with one agent';

describe('the choices of a plan that waits', () => {
  function served() {
    const set = setup();
    const { carnet, session } = set;
    const resumable = () =>
      carnet.agents.setHarnessRef(carnet.agents.require(session, 'csv').id, 'conversation-1');
    const handInWith = (content: string) => {
      writeFileSync(set.reportPath, content);
      carnet.agents.finishWith(session, 'csv', {
        reportPath: set.reportPath,
        recommendedThen: { then: 'promote implement', reason: 'one agent is enough' },
      });
    };
    const options = () => set.item().options;
    const recommended = () =>
      options()
        .filter((option) => option.recommended)
        .map(({ label }) => label);
    const report = () => summarizeReport(carnet, session, 'csv');
    return { ...set, resumable, handInWith, options, recommended, report };
  }

  test('recommends approving several steps, never one agent for them', () => {
    const { handInWith, options, recommended, item, report, carnet, session } = served();
    handInWith(plan(S1, S2));
    expect(options()[0]!.label).toBe('Approve the 2 steps');
    expect(recommended()).toEqual(['Approve the 2 steps']);
    expect(options().find(({ label }) => label === WHOLE)).toMatchObject({
      recommended: false,
      confirm: expect.stringContaining('all 2 steps'),
    });
    expect(item().note).not.toContain('one agent is enough');

    const summary = report();
    expect(summary.next).toContain('**Approve the 2 steps (Recommended):**');
    expect(summary.next).not.toContain(`${WHOLE} (Recommended)`);
    expect(summary.options.filter((option) => option.recommended)).toEqual([]);
    expect(summary.recommendedThen).toBeUndefined();

    carnet.supervisor.reply(session, { item: item().id, option: options()[0]!.id }, HOST);
    const [approved] = pendingList(carnet, session, [], HOST).aside;
    expect(approved!.options.filter((option) => option.recommended)).toEqual([]);
  });

  test.each([
    ['no steps block', TEXT_PLAN, 'add the `steps` block'],
    ['a block with errors', plan(S1, step('id: s2, kind: nope')), 'No kind named nope'],
    [
      'a block that does not parse',
      '## Plan\n\n```yaml\nsteps:\n  - { id: s1, title: t\n  - { id: s2 }\n```\n',
      'Fix the `steps`',
    ],
  ])('has several steps split first, with %s', (_name, content, told) => {
    const { handInWith, resumable, options, recommended, item, report, carnet, session, approve } =
      served();
    handInWith(content);
    resumable();
    const split = 'Split it into steps, one agent each';
    expect(options()[0]).toMatchObject({ id: 'plan:split', label: split });
    expect(recommended()).toEqual([split]);
    expect(options().map(({ id }) => id)).toContain('next:promote:implement');
    expect(report().next).toContain(`**${split} (Recommended):** \`agent_modify\` csv`);
    expect(report().next).toContain(told);

    const reply = carnet.supervisor.reply(session, { item: item().id, option: 'plan:split' }, HOST);
    expect(reply.line!.sent).toContain(told);
    expect(reply.effects).toMatchObject([{ type: 'wake', message: reply.line!.sent }]);
    expect(carnet.agents.require(session, 'csv').status).toBe('running');

    handInWith(plan(S1, S2));
    carnet.agents.turnEnded(carnet.agents.require(session, 'csv').id);
    expect(carnet.plans.latest(carnet.agents.require(session, 'csv').id)!.n).toBe(2);
    approve();
  });

  test('leaves one agent out of the line the session reads for several steps', () => {
    const { handInWith, carnet, session } = served();
    const line = () => endedContext(carnet, carnet.agents.require(session, 'csv')).data;
    handInWith(plan(S1));
    expect(line()).toMatchObject({ recommendedThen: 'promote implement' });
    handInWith(plan(S1, S2));
    expect(line()).not.toHaveProperty('recommendedThen');
  });

  test('checks the models for agent_report as for the card', () => {
    const { handInWith, resumable, carnet, session } = served();
    handInWith(plan(S1, step('id: s2, kind: implement, run: { model: nope }')));
    resumable();
    const next = summarizeReport(carnet, session, 'csv', HOST).next;
    expect(next).toContain('Split it into steps, one agent each (Recommended)');
    expect(next).not.toContain('Approve the 2 steps');
  });

  test('never recommends two options of one item', () => {
    const { handInWith, resumable, carnet, session, reportPath } = served();
    const twice = () =>
      pendingItems(carnet, session, [], HOST).filter(
        (entry) => entry.options.filter((option) => option.recommended).length > 1,
      );
    const contents = [plan(S1), plan(S1, S2), plan(S1, step('id: s2, kind: nope')), TEXT_PLAN];
    for (const content of contents) {
      handInWith(content);
      expect(twice()).toEqual([]);
    }
    resumable();
    expect(twice()).toEqual([]);
    carnet.agents.modify(session, 'csv', 'Ask me.');
    carnet.agents.finishWith(session, 'csv', {
      reportPath,
      questions: [{ text: 'Which?', recommendation: 'sonnet' }],
    });
    carnet.agents.turnEnded(carnet.agents.require(session, 'csv').id);
    expect(twice()).toEqual([]);
  });

  test('keeps the answers given when the plan is split', () => {
    const { resumable, item, carnet, session, reportPath } = served();
    writeFileSync(reportPath, TEXT_PLAN);
    carnet.agents.finishWith(session, 'csv', {
      reportPath,
      questions: [{ text: 'Which?', recommendation: 'sonnet' }],
    });
    resumable();
    carnet.supervisor.reply(session, { item: item().id, text: 'sonnet' }, HOST);
    carnet.supervisor.reply(session, { item: item().id, option: 'plan:split' }, HOST);
    expect(carnet.questions.list(session, 'csv')).toMatchObject([{ answer: 'sonnet' }]);
  });

  test('says when the agent cannot be resumed to split it', () => {
    const { handInWith, options, recommended, item, report, carnet, session } = served();
    handInWith(TEXT_PLAN);
    expect(options()[0]).toMatchObject({
      label: 'Cannot split it into steps: csv cannot be resumed',
      unavailable: true,
    });
    expect(recommended()).toEqual([]);
    expect(report().next).toContain('csv cannot be resumed');
    expect(report().next).not.toContain('(Recommended)');
    expect(() =>
      carnet.supervisor.reply(session, { item: item().id, option: 'plan:split' }, HOST),
    ).toThrow(expect.objectContaining({ code: 'OPTION_NOT_OFFERED' }));
  });

  test.each([
    ['one step', plan(S1), ['Implement next', 'Approve the step']],
    ['no step', '## Plan\n\nRename it.\n', ['Approve and launch']],
  ])('is left as it was with %s', (_name, content, first) => {
    const { handInWith, resumable, options, recommended } = served();
    handInWith(content);
    resumable();
    const labels = options().map(({ label }) => label);
    expect(labels).toEqual(expect.arrayContaining(first));
    expect(labels).not.toContain('Split it into steps, one agent each');
    expect(recommended()).toHaveLength(1);
    expect(recommended()[0]).not.toBe('Approve the step');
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
    expect(view().jobs[0]!.agents).toEqual([expect.stringMatching(/^lead-/), 'csv']);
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

  test('says the orchestrator still leads the job when the amendment is approved', () => {
    const { approve } = amendedAfter(() => {});
    const lead = expect.stringMatching(/^lead-/) as string;
    expect(approve('approve:2').contexts).toMatchObject([{ data: { lead } }]);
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

describe('in a workspace without a repository', () => {
  const PLAN = plan(step('id: s1, kind: implement'), step('id: s2, kind: research, deps: [s1]'));

  test('the approval is refused with what to do, and not offered', () => {
    const f = setup();
    f.handIn(PLAN);
    const bare = openWorkspaceCarnet({ ...f.workspace, repos: [] }, { env: f.env });
    const item = pendingItems(bare, f.session, [], HOST).find(({ agent }) => agent === 'csv')!;

    expect(item.note).toContain('This workspace has no repository, and step s1 works in one');
    expect(item.note).toContain('rucher ws add <path> --ws shop');
    const approve = item.options.find(({ id }) => id.startsWith('approve:'))!;
    expect(approve.unavailable).toBe(true);
    expect(() => bare.plans.approve(f.session, 'csv', 1, HOST)).toThrow('has no repository');
    expect(bare.steps.ofPlan(bare.agents.require(f.session, 'csv').id)).toEqual([]);
  });

  test('a step blocked for it speaks to the user, offers no start and is told once', () => {
    const f = setup();
    f.handIn(PLAN);
    f.approve();
    const bare = openWorkspaceCarnet({ ...f.workspace, repos: [] }, { env: f.env });
    const start = () => startReadySteps(bare, f.session, HOST);
    const told = () => bare.mainContext.list(f.session, { kinds: ['step.blocked'] });

    start();
    const item = pendingItems(bare, f.session, [], HOST).find(({ id }) => id.endsWith(':s1'))!;
    expect(item.text).toContain('Add one with `rucher ws add <path> --ws shop`');
    expect(item.text).not.toContain('isolated');
    expect(item.options.map(({ id }) => id)).toEqual(['step:skip']);
    bare.steps.restart(f.session, f.job(), 's1');
    start();
    expect(told()).toHaveLength(1);
  });

  test('a promotion that needs one is not offered, and is refused for the user', () => {
    const f = setup();
    f.handIn(plan(step('id: s1, kind: implement')));
    const bare = openWorkspaceCarnet({ ...f.workspace, repos: [] }, { env: f.env });
    const item = pendingItems(bare, f.session, [], HOST).find(({ agent }) => agent === 'csv')!;
    const promote = item.options.find(({ id }) => id === 'next:promote:implement')!;

    expect(promote).toMatchObject({ unavailable: true, recommended: false });
    expect(() =>
      bare.supervisor.reply(f.session, { item: item.id, option: promote.id }, HOST),
    ).toThrow('Add one with `rucher ws add <path> --ws shop`');
  });
});

describe('in a workspace with several repositories', () => {
  const two = (f: ReturnType<typeof setup>) =>
    openWorkspaceCarnet(
      { ...f.workspace, repos: [...f.workspace.repos, { name: 'other', path: '/nowhere' }] },
      { env: f.env },
    );

  test('a step that names none is at fault in the plan check, unless it carries one on', () => {
    const f = setup();
    const carnet = two(f);
    const content = plan(
      step('id: s1, kind: implement'),
      step('id: s2, kind: implement, repos: [shop-0]'),
      step('id: r1, kind: review, target: s2'),
      step('id: s3, kind: implement, continue: r1'),
    );
    const { problems } = checkPlan(carnet, f.session, content, HOST);

    expect(problems).toMatchObject([
      { step: 's1', field: 'repos', fix: 'write repos: [<one of shop-0, other>]' },
    ]);
  });

  test('an approved step that names none offers no start', () => {
    const f = setup();
    f.handIn(plan(step('id: s1, kind: implement'), step('id: s2, kind: research, deps: [s1]')));
    f.approve();
    const carnet = two(f);
    startReadySteps(carnet, f.session, HOST);
    const item = pendingItems(carnet, f.session, [], HOST).find(({ id }) => id.endsWith(':s1'))!;

    expect(item.text).toContain('the step names none');
    expect(item.options.map(({ id }) => id)).toEqual(['step:skip']);
  });
});

describe('loads of a plan', () => {
  const numbered = plan(
    step('id: s1, kind: implement, repos: [shop-0], level: 3'),
    step('id: s2, kind: implement, repos: [shop-0], level: 4'),
  );

  function setStep(made: ReturnType<typeof setup>, value: string) {
    const { carnet, session } = made;
    return carnet.plans.setStep(session, 'csv', {
      base: carnet.plans.latest(carnet.agents.require(session, 'csv').id)?.n ?? 0,
      step: 's1',
      field: 'load',
      value,
      atWork: () => false,
      host: HOST,
    });
  }

  test('are all put in words by the first change of a step', () => {
    const made = setup();
    made.handIn(numbered);
    const { content } = setStep(made, 'light');
    expect(content.trimEnd()).toBe(
      numbered.replace('level: 3', 'load: light').replace('level: 4', 'load: very heavy').trimEnd(),
    );
  });

  test('are put in words by a saved edit', () => {
    const made = setup();
    made.handIn(numbered);
    setStep(made, 'heavy');
    const { content } = made.save(numbered.replace('level: 4', 'level: 2'));
    expect(content).toContain('load: heavy');
    expect(content).toContain('load: medium');
    expect(content).not.toContain('level:');
  });

  test.each(['load: huge', 'level: heavy'])(
    'are given with none picked over %s, each then written',
    (written) => {
      const made = setup();
      made.handIn(plan(step(`id: s1, kind: implement, ${written}, repos: [shop-0]`)));
      const { load } = made.carnet.plans.stepChoices(made.session, 'csv', 's1', HOST);
      expect(load!.value).toBeNull();
      expect(setStep(made, 'medium').content).toContain('load: medium');
    },
  );

  test('are given with their four choices, that of the kind included', () => {
    const made = setup();
    made.handIn(plan(step('id: s1, kind: implement, repos: [shop-0]')));
    const { load } = made.carnet.plans.stepChoices(made.session, 'csv', 's1', HOST);
    expect(load!.value).toBe('medium');
    expect(load!.choices.map(({ value }) => value)).toEqual([
      'light',
      'medium',
      'heavy',
      'very heavy',
    ]);
    expect(load!.choices[0]!.explanation).toBe(
      'Light: reads and edits files. Sets the room it needs to start. After that, its real use counts.',
    );
  });

  test('stay as written in an approved plan, its stored steps keeping their levels', () => {
    const made = setup();
    made.handIn(numbered);
    made.approve();
    const levels = made
      .reopen()
      .steps.list(made.job())
      .map(({ step: one }) => one.level);
    expect(levels).toEqual([3, 4]);
    const amended = numbered.replace('level: 4', 'level: 2');
    expect(made.save(amended).content).toBe(amended);
  });
});
