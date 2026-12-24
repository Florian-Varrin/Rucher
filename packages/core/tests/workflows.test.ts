import { globalConfigPath, loadKinds, loadWorkflows } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import { type Carnet, createWorkspace, openCarnetStore } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION, tempDirectory, testHome } from './helpers.ts';

let carnet: Carnet;
let root: string;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[])
    .map((content) => content.text ?? '')
    .join('\n');
  return { text, isError: result.isError === true };
}

beforeEach(async () => {
  const made = makeCarnet();
  carnet = made.carnet;
  root = made.root;
  const server = createCarnetServer({
    carnet,
    env: { CLAUDE_CODE_SESSION_ID: SESSION },
    cwd: root,
    ppid: 1,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
});

function report(name: string, body: string): string {
  const path = join(root, `${name}-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(path, body);
  return path;
}

function userWorkflow(env: NodeJS.ProcessEnv, file: string, text: string): void {
  const directory = join(rucherPaths(env).config, 'workflows');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), text);
}

const run = (id: number) => carnet.runs.get(id)!;

test('the built-in workflows load and hold', () => {
  const env = testHome();
  const workflows = loadWorkflows(
    loadKinds(rucherPaths(env).config, null),
    rucherPaths(env).config,
    null,
  );
  expect(workflows.problems).toEqual([]);
  expect([...workflows.resolved.keys()].sort()).toEqual(['bugfix', 'feature', 'plan-implement']);
  expect(workflows.resolved.get('feature')?.value.steps?.map((step) => step.kind)).toEqual([
    'plan',
    'implement',
    'review',
  ]);
});

test('spike is no longer built in: a user one still runs, and its run reads from its snapshot', async () => {
  expect((await call('agent_start', { name: 'probe', task: 't', kind: 'spike' })).isError).toBe(
    true,
  );
  const file = join(rucherPaths(carnet.env).config, 'workflows', 'spike.md');
  userWorkflow(carnet.env, 'spike.md', '---\nname: spike\nsteps:\n  - kind: research\n---\n');
  expect((await call('agent_start', { name: 'probe', task: 't', kind: 'spike' })).text).toContain(
    'Workflow spike (run 1): step 1/1 research',
  );
  rmSync(file);
  await call('agent_done', {
    name: 'probe',
    report_path: report('probe', '## For the main\n\nok'),
  });
  expect((await call('agent_report', { name: 'probe' })).text).toContain('Workflow spike (run 1)');
});

test('workflow checks refuse what a run could not follow, and extends finds cycles', () => {
  const env = testHome();
  const bad = (file: string, steps: string) =>
    userWorkflow(env, `${file}.md`, `---\nname: ${file}\nsteps:\n${steps}\n---\n`);
  bad('unknown', '  - kind: nope');
  bad('jump', '  - kind: research\n  - kind: review\n    via: promote');
  bad('loopy', '  - kind: research\n  - kind: plan\n    via: spawn\n    loop: { back: inject }');
  bad(
    'runner',
    '  - kind: research\n    run: claude-code/opus\n  - kind: plan\n    via: promote\n    run: claude-code/sonnet',
  );
  bad('elsewhere', '  - kind: research\n    then: inject\n  - kind: plan\n    via: promote');
  bad('research', '  - kind: research');
  bad('first', '  - kind: research\n    via: spawn');
  bad('forked', '  - kind: research\n  - kind: plan\n    via: promote\n    mode: fork');
  bad(
    'spent',
    '  - kind: implement\n  - kind: review\n    via: spawn\n    loop: { back: resume source, exhausted: promote plan }',
  );
  bad(
    'again',
    '  - kind: implement\n  - kind: review\n    via: spawn\n    loop: { back: resume source, exhausted: resume source }',
  );
  userWorkflow(env, 'a.md', '---\nname: a\nextends: b\n---\n');
  userWorkflow(env, 'b.md', '---\nname: b\nextends: a\n---\n');
  const workflows = loadWorkflows(
    loadKinds(rucherPaths(env).config, null),
    rucherPaths(env).config,
    null,
  );
  const problem = (name: string) =>
    workflows.problems
      .filter((item) => item.name === name)
      .map((item) => item.message)
      .join(' | ');
  expect(problem('unknown')).toContain('no valid kind named nope');
  expect(problem('jump')).toContain("via promote needs promote review in research's then");
  expect(problem('loopy')).toContain("loop back inject is not in plan's then");
  expect(problem('runner')).toContain("via promote keeps the agent's harness and model");
  expect(problem('elsewhere')).toContain('leads elsewhere than the next step');
  expect(problem('research')).toContain('a kind is named research too');
  expect(problem('first')).toContain('the first step starts the run');
  expect(problem('forked')).toContain('mode fork needs via spawn');
  expect(problem('spent')).toContain("loop exhausted promote plan is not in review's then");
  expect(problem('again')).toContain('would send back past the rounds');
  expect(problem('a')).toContain('extends cycle');
  expect(workflows.resolved.has('a')).toBe(false);
});

test('extends merges steps by index, a step beyond the inherited list added at the end', () => {
  const env = testHome();
  userWorkflow(
    env,
    'feature.md',
    [
      '---',
      'name: feature',
      'extends: feature',
      'steps:',
      '  - run: grok-build/grok-4.7',
      '  - kind: implement',
      '  - run: claude-code/opus',
      '---',
      '',
    ].join('\n'),
  );
  userWorkflow(
    env,
    'append.md',
    '---\nname: append\nextends: plan-implement\nsteps:\n  - {}\n  - {}\n  - kind: review\n    via: spawn\n---\n',
  );
  userWorkflow(
    env,
    'swap.md',
    '---\nname: swap\nextends: feature\nsteps:\n  - {}\n  - kind: review\n---\n',
  );
  userWorkflow(env, 'bare.md', '---\nname: bare\nsteps:\n  - run: claude-code\n---\n');
  userWorkflow(
    env,
    'rerun.md',
    '---\nname: rerun\nextends: feature\nsteps:\n  - run: claude-code/opus\n  - run: claude-code/sonnet\n---\n',
  );
  const workflows = loadWorkflows(
    loadKinds(rucherPaths(env).config, null),
    rucherPaths(env).config,
    null,
  );
  const problem = (name: string) =>
    workflows.problems
      .filter((item) => item.name === name)
      .map((item) => item.message)
      .join(' | ');
  expect(problem('feature')).toBe('');
  expect(workflows.resolved.get('feature')?.layer).toBe('user');
  expect(workflows.resolved.get('feature')?.value.steps).toEqual([
    { kind: 'plan', run: { harness: 'grok-build', model: 'grok-4.7' } },
    { kind: 'implement', via: 'promote' },
    {
      kind: 'review',
      via: 'spawn',
      loop: { back: 'resume source', rounds: 3, exhausted: 'promote implement' },
      then: 'inject',
      run: { harness: 'claude-code', model: 'opus' },
    },
  ]);
  expect(problem('append')).toBe('');
  expect(workflows.resolved.get('append')?.value.steps?.map((step) => step.kind)).toEqual([
    'plan',
    'implement',
    'review',
  ]);
  expect(problem('swap')).toContain('step 2 (review): via promote or via spawn');
  expect(problem('bare')).toContain('step 1: kind is required');
  expect(problem('rerun')).toContain("via promote keeps the agent's harness and model");
});

test('feature runs from plan to review, a human gesture between each step', async () => {
  const started = await call('agent_start', {
    name: 'cart',
    task: 'Add a cart',
    kind: 'feature',
    base_commit: 'abc',
  });
  expect(started.text).toContain(
    'Workflow feature (run 1): step 1/3 plan, next implement (promote)',
  );
  const cart = () => carnet.agents.require(SESSION, 'cart');
  expect(cart()).toMatchObject({ kind: 'plan', workflowRun: 1, stepIndex: 0 });

  await call('agent_done', {
    name: 'cart',
    report_path: report('cart', '## Plan\n\n1. Add the table\n2. Add the route'),
    questions: [{ text: 'Session or user cart?', recommendation: 'user' }],
  });
  expect(cart().status).toBe('answer');
  await call('agent_answer', { name: 'cart', answers: [{ n: 1, answer: 'user' }] });
  const plan = (await call('agent_report', { name: 'cart' })).text;
  expect(plan).toContain('Workflow feature (run 1): step 1/3 plan, next implement (promote)');
  expect(plan).toContain(
    "**Implement the whole plan with one agent (Recommended):** the workflow's next step: `agent_promote` with `kind: implement`",
  );
  expect(plan).toContain('`ISOLATION_REQUIRED` gives the `git worktree add` command');

  expect(
    (await call('agent_promote', { name: 'cart', kind: 'implement', isolated: '/wt/cart' })).text,
  ).toContain('workflow feature (run 1): step 2/3 implement');
  expect(run(1)).toMatchObject({ stepIndex: 1 });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- cart') });
  expect(cart().status).toBe('apply');
  const implement = (await call('agent_report', { name: 'cart' })).text;
  expect(implement).toContain('**Spawn review (Recommended):**');
  expect(implement).toContain('`workflow_run: 1`');
  const alternatives = implement.indexOf('Alternatives, off the workflow');
  expect(alternatives).toBeGreaterThan(implement.indexOf('**More options (e):**'));
  expect(implement.indexOf('**Later:**')).toBeLessThan(alternatives);
  expect(implement.slice(alternatives)).toContain('**Apply:**');

  expect(
    (await call('agent_start', { name: 'cart-check', task: 'Review', workflow_run: 1 })).text,
  ).toContain('MISSION_REQUIRED');
  const review = await call('agent_start', {
    name: 'cart-check',
    task: 'Review the cart',
    workflow_run: 1,
    mission: 'Check the cart against its plan',
  });
  expect(review.text).toContain('step 3/3 review');
  expect(review.text).toContain('subagent_type rucher:review');
  expect(carnet.agents.require(SESSION, 'cart-check')).toMatchObject({
    kind: 'review',
    target: 'cart',
    stepIndex: 2,
  });
  expect(run(1)).toMatchObject({
    stepIndex: 2,
    agentId: carnet.agents.require(SESSION, 'cart-check').id,
  });
  const afterSpawn = (await call('agent_report', { name: 'cart' })).text;
  expect(afterSpawn).toContain('Waiting on its review cart-check');
  expect(afterSpawn).not.toContain('Spawn review');
  expect(afterSpawn).not.toContain('**Apply');

  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nOK with remarks'),
    findings: [{ severity: 'to_fix', text: 'no index', location: 'db.ts:3', route: 'in main' }],
  });
  const findings = (await call('review_findings', { name: 'cart-check' })).text;
  expect(findings).toContain('route: send back (reviewer: in main)');
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'discuss' }] });
  expect(carnet.agents.require(SESSION, 'cart-check').status).toBe('discussing');
  const decided = await call('review_decide', {
    name: 'cart-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  expect(decided.text).toContain(
    'cart-check: round 1 of 3 sent back, stays open until cart finishes',
  );
  expect(decided.text).toContain('send to cart:');
  expect(run(1)).toMatchObject({ status: 'looping', reviewRounds: 1 });
  expect(carnet.agents.require(SESSION, 'cart-check')).toMatchObject({
    status: 'review',
    blockedOn: 'cart',
  });
  expect((await call('agent_report', { name: 'cart-check' })).text).toContain('Waits for cart');

  await call('agent_step', { name: 'cart', step: 'answered', next: 'running' });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- index') });
  const back = (await call('agent_report', { name: 'cart' })).text;
  expect(back).toContain("**Back to cart-check (Recommended):** the workflow's loop, round 1 of 3");

  await call('agent_step', { name: 'cart-check', step: 'answered', next: 'running' });
  expect(run(1).status).toBe('running');
  expect((await call('agent_update', { name: 'cart-check', status: 'running' })).text).toContain(
    'Resources: rounds sent back 1/3',
  );
  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nOK with remarks'),
    findings: [{ severity: 'suggestion', text: 'rename' }],
  });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  const last = await call('review_decide', {
    name: 'cart-check',
    decisions: [{ n: 1, decision: 'fixed' }],
  });
  expect(last.text).toContain('cart-check triaged');
  expect(last.text).toContain('Workflow feature (run 1) done');
  expect(run(1).status).toBe('done');
  expect((await call('agent_report', { name: 'cart' })).text).toContain('**Apply (Recommended):**');
});

test('a loop sends back at most its rounds, then the run goes on with the open findings', async () => {
  userWorkflow(
    carnet.env,
    'twice.md',
    [
      '---',
      'name: twice',
      'steps:',
      '  - kind: implement',
      '  - kind: review',
      '    via: spawn',
      '    loop: { back: resume source, rounds: 2 }',
      '  - kind: implement',
      '    via: spawn',
      '---',
    ].join('\n'),
  );
  await call('agent_start', { name: 'ring', task: 't', kind: 'twice', isolated: '/wt/ring' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring-check', task: 't', workflow_run: 1, mission: 'm' });
  const reviewer = carnet.agents.require(SESSION, 'ring-check').id;

  for (const round of [1, 2]) {
    await call('agent_done', {
      name: 'ring-check',
      report_path: report('check', '## Verdict\n\nNeeds rework'),
      findings: [{ severity: 'blocking', text: `bug ${round}` }],
    });
    await call('review_decide', { name: 'ring-check', decisions: [{ n: 1, decision: 'fix' }] });
    const sent = await call('review_decide', {
      name: 'ring-check',
      decisions: [{ n: 1, decision: 'sent' }],
    });
    expect(sent.text).toContain(`round ${round} of 2 sent back`);
    await call('agent_step', { name: 'ring', step: 'answered', next: 'running' });
    await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- y') });
    await call('agent_step', { name: 'ring-check', step: 'answered', next: 'running' });
    expect(carnet.agents.require(SESSION, 'ring-check').id).toBe(reviewer);
  }
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [
      { severity: 'blocking', text: 'still wrong' },
      { severity: 'suggestion', text: 'later' },
    ],
  });
  const findings = (await call('review_findings', { name: 'ring-check' })).text;
  expect(findings).not.toContain('send back');
  await call('review_decide', {
    name: 'ring-check',
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'deferred' },
    ],
  });
  const exit = await call('review_decide', {
    name: 'ring-check',
    decisions: [{ n: 1, decision: 'fixed' }],
  });
  expect(exit.text).toContain('ring-check: 1 deferred, stays open');
  expect(exit.text).toContain('Workflow run 1 goes on with its next step:');
  expect(exit.text).toContain('**Spawn implement:**');
  expect(run(1)).toMatchObject({ status: 'running', reviewRounds: 2, stepIndex: 1 });

  await call('agent_start', { name: 'ring-polish', task: 't', workflow_run: 1, isolated: false });
  const next = carnet.agents.require(SESSION, 'ring-polish');
  expect(next.attachments).toEqual([{ type: 'findings', review: reviewer, n: [2] }]);
  expect(run(1)).toMatchObject({ stepIndex: 2, agentId: next.id, reviewRounds: 0 });
  expect(carnet.brief(SESSION, 'ring-polish').parts.map((part) => part.title)).toContain(
    'Findings 2 of ring-check',
  );
});

async function loopOnce(name: string, loop: string): Promise<number> {
  userWorkflow(
    carnet.env,
    `${name}.md`,
    [
      '---',
      `name: ${name}`,
      'steps:',
      '  - kind: implement',
      '  - kind: review',
      '    via: spawn',
      `    loop: ${loop}`,
      '---',
    ].join('\n'),
  );
  await call('agent_start', {
    name: 'ring',
    task: 't',
    kind: name,
    isolated: '/wt/ring',
    base_commit: 'b1',
  });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring-check', task: 't', workflow_run: 1, mission: 'm' });
  return carnet.agents.require(SESSION, 'ring-check').id;
}

async function sendBackRound(): Promise<string> {
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'blocking', text: 'bug' }],
  });
  await call('review_decide', { name: 'ring-check', decisions: [{ n: 1, decision: 'fix' }] });
  const sent = await call('review_decide', {
    name: 'ring-check',
    decisions: [{ n: 1, decision: 'sent' }],
  });
  await call('agent_step', { name: 'ring', step: 'answered', next: 'running' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- y') });
  await call('agent_step', { name: 'ring-check', step: 'answered', next: 'running' });
  return sent.text;
}

test('a loop without rounds takes the budget default, its own rounds otherwise', async () => {
  mkdirSync(rucherPaths(carnet.env).config, { recursive: true });
  writeFileSync(
    globalConfigPath(rucherPaths(carnet.env).config),
    JSON.stringify({ autonomy: { budget: { reviewRounds: 1 } } }),
  );
  await loopOnce('budget', '{ back: resume source }');
  expect(await sendBackRound()).toContain('round 1 of 1 sent back');
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'blocking', text: 'again' }],
  });
  expect((await call('review_findings', { name: 'ring-check' })).text).not.toContain('send back');
});

test('loop rounds spent with findings open: the reviewer keeps them and is promoted in the implementer worktree', async () => {
  const reviewer = await loopOnce(
    'once',
    '{ back: resume source, rounds: 1, exhausted: promote implement }',
  );
  expect(await sendBackRound()).toContain('round 1 of 1 sent back');
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [
      { severity: 'blocking', text: 'still wrong', route: 'in main' },
      { severity: 'suggestion', text: 'style' },
    ],
  });
  const findings = (await call('review_findings', { name: 'ring-check' })).text;
  expect(findings).toContain('route: promote implement');
  expect(findings).not.toContain('send back');
  await call('review_decide', {
    name: 'ring-check',
    decisions: [
      { n: 1, decision: 'fix' },
      { n: 2, decision: 'ignored', reason: 'taste' },
    ],
  });
  const kept = await call('review_decide', {
    name: 'ring-check',
    decisions: [{ n: 1, decision: 'promoted' }],
  });
  expect(kept.text).toContain("ring-check: keeps 1 to fix itself, in ring's worktree, stays open");
  expect(kept.text).toContain('`agent_promote` ring-check with `kind: implement`');
  expect(kept.text).not.toContain('Workflow');
  expect(carnet.agents.require(SESSION, 'ring-check').status).toBe('review');
  expect((await call('agent_report', { name: 'ring-check' })).text).toContain(
    'The triage kept findings for ring-check to fix itself',
  );

  const promoted = await call('agent_promote', { name: 'ring-check', kind: 'implement' });
  expect(promoted.text).toContain('ring-check-2 started as implement, from review ring-check');
  expect(promoted.text).toContain('workflow once (run 1) done');
  expect(promoted.text).toContain('ring dropped: its worktree goes on here');
  expect(carnet.agents.require(SESSION, 'ring-check-2')).toMatchObject({
    kind: 'implement',
    isolatedSpace: '/wt/ring',
    providerData: { baseCommit: 'b1' },
  });
  expect(carnet.agents.get(SESSION, 'ring-check')?.status).toBe('closed');
  expect(carnet.agents.get(SESSION, 'ring')?.status).toBe('closed');
  expect(run(1).status).toBe('done');
  expect(carnet.agents.require(SESSION, 'ring-check-2').attachments).toContainEqual({
    type: 'findings',
    review: reviewer,
    n: [1],
  });
  expect(carnet.brief(SESSION, 'ring-check-2').parts.map((part) => part.title)).toContain(
    'Findings 1 of ring-check',
  );
});

test('a loop that ends clean never takes its exhausted step', async () => {
  await loopOnce('clean', '{ back: resume source, rounds: 1, exhausted: promote implement }');
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nOK with remarks'),
    findings: [{ severity: 'suggestion', text: 'tidy' }],
  });
  const findings = (await call('review_findings', { name: 'ring-check' })).text;
  expect(findings).toContain('route: send back');
  await call('review_decide', { name: 'ring-check', decisions: [{ n: 1, decision: 'fix' }] });
  const closed = await call('review_decide', {
    name: 'ring-check',
    decisions: [{ n: 1, decision: 'fixed' }],
  });
  expect(closed.text).toContain('ring-check triaged');
  expect(run(1).status).toBe('done');
  expect(carnet.agents.require(SESSION, 'ring')).toMatchObject({ kind: 'implement' });
});

test('--from skips steps, a run step refuses the wrong kind, and an off-path promote leaves the run', async () => {
  expect(
    (await call('agent_start', { name: 'auth', task: 't', kind: 'feature', from: 'waves' })).text,
  ).toContain('Workflow feature has no waves step');
  expect(
    (await call('agent_start', { name: 'auth', task: 't', kind: 'research', from: 'plan' })).text,
  ).toContain('from goes with a workflow');
  const started = await call('agent_start', {
    name: 'auth',
    task: 't',
    kind: 'bugfix',
    from: 'implement',
  });
  expect(started.text).toContain('ISOLATION_REQUIRED');
  await call('agent_start', {
    name: 'sso',
    task: 't',
    kind: 'feature',
    from: 'implement',
    isolated: '/wt/sso',
  });
  expect(carnet.agents.require(SESSION, 'sso')).toMatchObject({ kind: 'implement', stepIndex: 1 });
  expect(
    (await call('agent_start', { name: 'x', task: 't', kind: 'implement', workflow_run: 1 })).text,
  ).toContain('starts review next, not implement');
  await call('agent_start', { name: 'cart', task: 't', kind: 'feature' });
  expect((await call('agent_start', { name: 'x', task: 't', workflow_run: 2 })).text).toContain(
    'goes on by promote implement',
  );
  userWorkflow(
    carnet.env,
    'probe.md',
    '---\nname: probe\nsteps:\n  - kind: research\n  - kind: plan\n    via: promote\n---\n',
  );
  await call('agent_start', { name: 'look', task: 't', kind: 'probe' });
  await call('agent_done', { name: 'look', report_path: report('look', '## For the main\n\nok') });
  expect(
    (await call('agent_promote', { name: 'look', kind: 'implement', isolated: '/wt/l' })).text,
  ).toContain('workflow probe (run 3) left: implement is off its path');
  expect(run(3).status).toBe('left');
  expect(carnet.agents.require(SESSION, 'look').workflowRun).toBeNull();
});

test('a step run is the launch level: a fork keeps the main harness, cold resolves it', async () => {
  userWorkflow(
    carnet.env,
    'mixed.md',
    ['---', 'name: mixed', 'steps:', '  - kind: research', '    run: grok-build/grok', '---'].join(
      '\n',
    ),
  );
  expect((await call('agent_start', { name: 'deep', task: 't', kind: 'mixed' })).text).toContain(
    'RUN_FIXED',
  );
  expect(
    (
      await call('agent_start', {
        name: 'deep',
        task: 't',
        kind: 'mixed',
        cold: true,
        mission: 'm',
      })
    ).text,
  ).toContain('HARNESS_UNAVAILABLE');
});

test('a step mode is the launch level: the launch flags win, a fork step keeps the main run', async () => {
  userWorkflow(
    carnet.env,
    'chain.md',
    [
      '---',
      'name: chain',
      'steps:',
      '  - { kind: research, mode: cold }',
      '  - { kind: plan, via: promote, mode: cold }',
      '---',
    ].join('\n'),
  );
  expect((await call('agent_start', { name: 'deep', task: 't', kind: 'chain' })).text).toContain(
    'MISSION_REQUIRED',
  );
  await call('agent_start', { name: 'deep', task: 't', kind: 'chain', fork: true });
  expect(carnet.agents.require(SESSION, 'deep').context).toBe('fork');
  await call('agent_done', { name: 'deep', report_path: report('deep', '## For the main\nx\n') });
  expect((await call('agent_promote', { name: 'deep', kind: 'plan' })).text).toContain(
    'MISSION_REQUIRED',
  );
  await call('agent_promote', { name: 'deep', kind: 'plan', mission: 'm' });
  expect(carnet.agents.require(SESSION, 'deep').status).toBe('closed');
  expect(carnet.agents.require(SESSION, 'deep-2')).toMatchObject({ context: 'cold', kind: 'plan' });
  expect(run(1)).toMatchObject({ stepIndex: 1, status: 'running' });
  expect(run(1).agentId).toBe(carnet.agents.require(SESSION, 'deep-2').id);

  const main = carnet.sessions.require(SESSION);
  userWorkflow(
    carnet.env,
    'forked.md',
    [
      '---',
      'name: forked',
      'steps:',
      `  - { kind: review, mode: fork, run: ${main.harness}/other }`,
      '---',
    ].join('\n'),
  );
  expect(
    (await call('agent_start', { name: 'look', task: 't', kind: 'forked', target: 'main' })).text,
  ).toContain('RUN_FIXED');
  userWorkflow(
    carnet.env,
    'forked.md',
    [
      '---',
      'name: forked',
      'steps:',
      `  - { kind: review, mode: fork, run: ${main.harness} }`,
      '---',
    ].join('\n'),
  );
  await call('agent_start', { name: 'look', task: 't', kind: 'forked', target: 'main' });
  expect(carnet.agents.require(SESSION, 'look').context).toBe('fork');
});

test('closing the implementer lets the loop reviewer resume', async () => {
  userWorkflow(
    carnet.env,
    'loop.md',
    [
      '---',
      'name: loop',
      'steps:',
      '  - kind: implement',
      '  - kind: review',
      '    via: spawn',
      '    loop: { back: resume source, rounds: 2 }',
      '---',
    ].join('\n'),
  );
  await call('agent_start', { name: 'cart', task: 't', kind: 'loop', isolated: '/wt/cart' });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- cart') });
  await call('agent_start', { name: 'cart-check', task: 't', workflow_run: 1, mission: 'm' });
  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'to_fix', text: 'no index' }],
  });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'sent' }] });
  const reviewer = () => carnet.agents.require(SESSION, 'cart-check');
  expect(reviewer()).toMatchObject({ blockedOn: 'cart' });
  expect(run(1).status).toBe('looping');

  for (const step of ['applying', 'applied', 'committed'] as const) {
    const refused = await call('agent_step', { name: 'cart', step, commit: 'abc123' });
    expect(refused.text).toContain('TARGET_HELD');
  }
  expect(carnet.agents.require(SESSION, 'cart').status).toBe('apply');
  expect((await call('agent_report', { name: 'cart-check' })).text).toContain(
    'Nothing to do here until then',
  );

  await call('agent_step', { name: 'cart', step: 'dropped' });
  expect(carnet.agents.require(SESSION, 'cart').status).toBe('closed');
  expect(reviewer()).toMatchObject({ status: 'review', blockedOn: 'cart' });
  expect(run(1).status).toBe('looping');
  const resumed = (await call('agent_report', { name: 'cart-check' })).text;
  expect(resumed).toContain('Ask with `AskUserQuestion`');
  expect(resumed).toContain(
    "**Back to cart-check (Recommended):** the workflow's loop, round 1 of 2",
  );
  expect(resumed).toContain('**Close:**');
  expect(resumed).toContain('**Later:**');
  expect(resumed).not.toContain('Nothing to do here until then');

  await call('agent_step', { name: 'cart-check', step: 'answered', next: 'running' });
  expect(reviewer().status).toBe('running');
  expect(reviewer().blockedOn).toBeNull();
  expect(run(1).status).toBe('running');
});

test('a feature reviewer resumed after its implementer closed keeps the run step up front', async () => {
  await call('agent_start', {
    name: 'cart',
    task: 't',
    kind: 'feature',
    from: 'implement',
    isolated: '/wt/cart',
  });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- cart') });
  await call('agent_start', { name: 'cart-check', task: 't', workflow_run: 1, mission: 'm' });
  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'to_fix', text: 'no index' }],
  });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'sent' }] });
  await call('agent_step', { name: 'cart', step: 'dropped' });
  expect(carnet.agents.require(SESSION, 'cart').status).toBe('closed');

  const resumed = (await call('agent_report', { name: 'cart-check' })).text;
  const firstPage = resumed.slice(0, resumed.indexOf('**More options (e):**'));
  expect(firstPage).toContain('**Back to cart-check (Recommended):**');
  expect(firstPage).toContain('**Inject:**');
  expect(firstPage).toContain('**Close:**');
  expect(resumed).not.toContain('Alternatives, off the workflow');
});

test('a kind edit reloads workflow checks on one store', () => {
  const env = {
    RUCHER_HOME: tempDirectory('rucher-home-'),
    CLAUDE_CONFIG_DIR: tempDirectory('claude-config-'),
  };
  createWorkspace('shop', { env });
  const store = openCarnetStore({ env });
  const shop = store.workspace('shop');
  const definition = shop.requireWorkspace().definition;
  const workflowFile = join(definition, 'workflows', 'gate.md');
  const kindFile = join(definition, 'kinds', 'scout.md');
  mkdirSync(join(definition, 'workflows'), { recursive: true });
  mkdirSync(join(definition, 'kinds'), { recursive: true });
  const workflow = (then: string) =>
    ['---', 'name: gate', 'steps:', '  - kind: scout', `    then: ${then}`, '---', ''].join('\n');
  const kind = (then: string) =>
    ['---', 'extends: research', 'abbr: sc', 'then:', `  - ${then}`, '---', 'Look.', ''].join('\n');
  const gate = () => shop.workflows();
  const resolved = () => gate().resolved.has('gate');

  writeFileSync(workflowFile, workflow('inject'));
  expect(resolved()).toBe(false);
  expect(
    gate().problems.some((problem) => problem.message.includes('no valid kind named scout')),
  ).toBe(true);

  writeFileSync(kindFile, kind('inject'));
  utimesSync(kindFile, new Date('2030-01-01'), new Date('2030-01-01'));
  expect(resolved()).toBe(true);
  expect(gate()).toBe(gate());

  writeFileSync(kindFile, kind('promote plan'));
  utimesSync(kindFile, new Date('2030-01-02'), new Date('2030-01-02'));
  expect(resolved()).toBe(false);
  expect(
    gate()
      .problems.map((problem) => problem.message)
      .join('\n'),
  ).toContain("then inject is not in scout's then");

  writeFileSync(workflowFile, workflow('promote plan'));
  utimesSync(workflowFile, new Date('2030-01-03'), new Date('2030-01-03'));
  expect(resolved()).toBe(true);
  store.close();
});

test('an invalid workflow is recorded and never stops a kind from starting', async () => {
  userWorkflow(carnet.env, 'broken.md', '---\nname: broken\nsteps: nope\n---\n');
  expect((await call('agent_start', { name: 'b', task: 't', kind: 'broken' })).text).toContain(
    'INVALID_WORKFLOW',
  );
  expect((await call('agent_start', { name: 'r', task: 't', kind: 'research' })).text).toContain(
    'r started',
  );
});
