import { loadKinds, loadWorkflows } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { loopAgain } from '../src/loop.ts';
import { runStepOf } from '../src/workflow-steps.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION, testHome } from './helpers.ts';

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

function definition(env: NodeJS.ProcessEnv, folder: string, file: string, text: string): void {
  const directory = join(rucherPaths(env).config, folder);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), text);
}

const CHECK_KIND = [
  '---',
  'abbr: vf',
  'mode: fork',
  'access: read-only',
  'target: required',
  'produces: [report]',
  'supervisor: [read]',
  'then: [inject, resume source, none]',
  '---',
  '',
  'Check the work of your target.',
].join('\n');

function workflow(env: NodeJS.ProcessEnv, name: string, loop: string): void {
  definition(
    env,
    'workflows',
    `${name}.md`,
    [
      '---',
      `name: ${name}`,
      'steps:',
      '  - kind: implement',
      '  - kind: verify',
      '    via: spawn',
      `    loop: ${loop}`,
      '---',
    ].join('\n'),
  );
}

beforeEach(async () => {
  const made = makeCarnet();
  carnet = made.carnet;
  root = made.root;
  definition(carnet.env, 'kinds', 'verify.md', CHECK_KIND);
  workflow(carnet.env, 'gen', '{ back: resume source, rounds: 2 }');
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

let counter = 0;
function report(name: string, body: string): string {
  const path = join(root, `${name}-${(counter += 1)}.md`);
  writeFileSync(path, body);
  return path;
}

const agent = (name: string) => carnet.agents.require(SESSION, name);
const run = () => carnet.runs.get(1)!;

async function startPair(): Promise<void> {
  await call('agent_start', { name: 'ring', task: 't', kind: 'gen', isolated: '/wt/ring' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  const checker = await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  expect(checker.isError).toBe(false);
}

async function checkerDone(note: string): Promise<void> {
  await call('agent_done', {
    name: 'ring-two',
    report_path: report('check', `## For the main\n\n${note}\n`),
  });
}

test('a loop on a report kind is accepted, a looper with no step before or no resume source is not', () => {
  const env = testHome();
  definition(env, 'kinds', 'verify.md', CHECK_KIND);
  definition(
    env,
    'kinds',
    'quick.md',
    CHECK_KIND.replace('then: [inject, resume source, none]', 'then: [inject, none]').replace(
      'abbr: vf',
      'abbr: qk',
    ),
  );
  workflow(env, 'ok', '{ back: resume source, rounds: 2, exhausted: inject }');
  workflow(env, 'wrongback', '{ back: inject }');
  definition(
    env,
    'workflows',
    'first.md',
    '---\nname: first\nsteps:\n  - kind: verify\n    loop: { back: resume source }\n---\n',
  );
  definition(
    env,
    'workflows',
    'promoted.md',
    '---\nname: promoted\nsteps:\n  - kind: implement\n  - kind: verify\n    via: promote\n    loop: { back: resume source }\n---\n',
  );
  definition(
    env,
    'workflows',
    'noresume.md',
    '---\nname: noresume\nsteps:\n  - kind: implement\n  - kind: quick\n    via: spawn\n    loop: { back: resume source }\n---\n',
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
  expect(problem('ok')).toBe('');
  expect(workflows.resolved.has('ok')).toBe(true);
  expect(problem('wrongback')).toContain('loop back must be resume source');
  expect(problem('first')).toContain('the first step has no step before it to loop with');
  expect(problem('promoted')).toContain('loop needs via spawn');
  expect(problem('noresume')).toContain("loop back resume source is not in quick's then");
});

test('a looping step gets the step before as its target, and holds it for every round', async () => {
  await startPair();
  expect(agent('ring-two').target).toBe('ring');

  const view = carnet.status.agent(agent('ring'));
  expect(view).toMatchObject({ awaiting: 'ring-two', blocked: true });
  expect((await call('agent_report', { name: 'ring' })).text).toContain(
    'Waiting on its verify ring-two',
  );

  const other = await call('agent_start', {
    name: 'again',
    task: 't',
    kind: 'verify',
    target: 'ring',
  });
  expect(other.text).toContain('TARGET_HELD');
  expect(other.text).toContain('ring is held by ring-two');
  expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).toContain(
    'TARGET_HELD',
  );
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).text).toContain(
    'TARGET_HELD',
  );
  expect(carnet.agents.get(SESSION, 'again')).toBeUndefined();
});

test('a report is sent back with its round counted, the target resumes it, and the rounds run out', async () => {
  await startPair();
  await checkerDone('The cart has no index.');

  const options = (await call('agent_report', { name: 'ring-two' })).text;
  expect(options).toContain('**Send back to ring:** round 1 of 2');
  expect(options).toContain('`agent_step sent_back`');

  const sent = await call('agent_step', {
    name: 'ring-two',
    step: 'sent_back',
    note: 'Also tests',
  });
  expect(sent.text).toContain('ring-two: round 1 of 2 sent back, stays open until ring finishes');
  expect(sent.text).toContain('send to ring:');
  expect(sent.text).toContain('The cart has no index.');
  expect(sent.text).toContain('Also tests');
  expect(run()).toMatchObject({ status: 'looping', reviewRounds: 1 });
  expect(agent('ring-two')).toMatchObject({ status: 'review', blockedOn: 'ring' });
  expect(agent('ring').status).toBe('running');

  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- index') });
  expect(carnet.status.agent(agent('ring'))).toMatchObject({ awaiting: null, blocked: false });
  const held = (await call('agent_report', { name: 'ring' })).text;
  expect(held).toContain("**Back to ring-two (Recommended):** the workflow's loop, round 1 of 2");
  expect(held).not.toContain('**Apply');
  expect(held).not.toContain('Promote');
  expect(held).toContain('**Close:**');
  expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).toContain(
    'TARGET_HELD',
  );

  const wake = await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' });
  expect(wake.isError).toBe(false);
  expect(run()).toMatchObject({ status: 'running', reviewRounds: 1 });
  expect(carnet.status.agent(agent('ring'))).toMatchObject({ awaiting: 'ring-two' });

  await checkerDone('Still missing the test.');
  expect((await call('agent_step', { name: 'ring-two', step: 'sent_back' })).text).toContain(
    'round 2 of 2 sent back',
  );
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- tests') });
  await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' });
  await checkerDone('Good.');

  const spent = (await call('agent_report', { name: 'ring-two' })).text;
  expect(spent).not.toContain('Send back to');
  expect(spent).not.toContain('sent_back');
  const again = await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  expect(again.isError).toBe(true);
  expect(again.text).toContain('sent back its 2 rounds already');
});

test('the loop ends with its looper: the target is applied again', async () => {
  await startPair();
  await checkerDone('Fine.');
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(true);

  await call('agent_step', { name: 'ring-two', step: 'dropped' });
  expect(run().status).toBe('done');
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(false);
});

test('closing the target releases it, and the looper waits on the supervisor', async () => {
  await startPair();
  await checkerDone('Fine.');
  await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  await call('agent_step', { name: 'ring', step: 'dropped' });
  expect(carnet.status.held(SESSION).size).toBe(0);
  const resumed = (await call('agent_report', { name: 'ring-two' })).text;
  expect(resumed).toContain('**Back to ring-two');
  expect(resumed).not.toContain('Nothing to do here until then');
});

test('a target waiting on a question is awaiting the looper too', async () => {
  await call('agent_start', { name: 'ring', task: 't', kind: 'gen', isolated: '/wt/ring' });
  await call('agent_done', {
    name: 'ring',
    report_path: report('ring', '## Done\n\n- x'),
    questions: [{ text: 'Which index?', recommendation: 'btree' }],
  });
  expect(carnet.status.agent(agent('ring'))).toMatchObject({ status: 'answer', awaiting: null });
  await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  expect(carnet.status.agent(agent('ring'))).toMatchObject({
    status: 'answer',
    awaiting: 'ring-two',
    blocked: true,
  });
});

test('spent rounds lead with exhausted, and applying it releases the target', async () => {
  workflow(carnet.env, 'once', '{ back: resume source, rounds: 1, exhausted: inject }');
  await call('agent_start', { name: 'ring', task: 't', kind: 'once', isolated: '/wt/ring' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  await checkerDone('One round.');
  await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- y') });
  await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' });
  await checkerDone('Still.');
  const spent = (await call('agent_report', { name: 'ring-two' })).text;
  expect(spent).not.toContain('Send back to');
  expect(spent.indexOf('**Inject')).toBeGreaterThan(-1);
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).text).toContain(
    'TARGET_HELD',
  );
  await call('agent_inject', { name: 'ring-two' });
  await call('agent_step', { name: 'ring-two', step: 'dropped', note: 'injected' });
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(false);
});

test('picking the next step of the run ends the loop and releases the target', async () => {
  definition(
    carnet.env,
    'workflows',
    'three.md',
    '---\nname: three\nsteps:\n  - kind: implement\n  - kind: verify\n    via: spawn\n    loop: { back: resume source }\n  - kind: implement\n    via: spawn\n---\n',
  );
  await call('agent_start', { name: 'ring', task: 't', kind: 'three', isolated: '/wt/ring' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  await checkerDone('Fine.');
  expect(carnet.status.held(SESSION).has('ring')).toBe(true);
  await call('agent_start', { name: 'ring-next', task: 't', workflow_run: 1, isolated: false });
  expect(run()).toMatchObject({ stepIndex: 2 });
  expect(carnet.status.held(SESSION).size).toBe(0);
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(false);
});

test('a looper recommending resume source leads with it, otherwise its kind decides', async () => {
  await startPair();
  await call('agent_done', {
    name: 'ring-two',
    report_path: report('check', '## For the main\n\nTighten it.\n'),
    recommended_then: { then: 'resume source', reason: 'one more round' },
  });
  const options = (await call('agent_report', { name: 'ring-two' })).text;
  expect(options).toContain('**Send back to ring (Recommended):** round 1 of 2');
});

test('findings loops keep their per-item send back, and refuse the step for the whole report', async () => {
  await call('agent_start', {
    name: 'cart',
    task: 't',
    kind: 'feature',
    from: 'implement',
    isolated: '/wt/cart',
  });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- cart') });
  await call('agent_start', { name: 'cart-check', task: 't', workflow_run: 1, mission: 'm' });
  expect((await call('agent_step', { name: 'cart', step: 'applying' })).text).toContain(
    'TARGET_HELD',
  );
  expect((await call('agent_promote', { name: 'cart', kind: 'plan' })).text).toContain(
    'TARGET_HELD',
  );
  const another = await call('agent_start', {
    name: 'cart-two',
    task: 't',
    kind: 'review',
    target: 'cart',
    mission: 'm',
  });
  expect(another.text).toContain('TARGET_HELD');
  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'to_fix', text: 'no index' }],
  });
  const refused = await call('agent_step', { name: 'cart-check', step: 'sent_back' });
  expect(refused.text).toContain('hands in findings');
});

test('a findings loop that ends clean releases its target', async () => {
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
    report_path: report('check', '## Verdict\n\nOK'),
    findings: [{ severity: 'suggestion', text: 'tidy' }],
  });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fixed' }] });
  expect(carnet.agents.require(SESSION, 'cart-check').status).toBe('closed');
  expect(carnet.status.held(SESSION).size).toBe(0);
  expect((await call('agent_step', { name: 'cart', step: 'applying' })).isError).toBe(false);
});

test('a looper is told how it loops in its brief', async () => {
  await startPair();
  const brief = (await call('agent_brief', { name: 'ring-two' })).text;
  expect(brief).toContain('## Loop');
  expect(brief).toContain('recommend `resume source`');
  expect((await call('agent_brief', { name: 'ring' })).text).not.toContain('## Loop');
});

test('a read-only target goes through a round, the hold and the release', async () => {
  definition(
    carnet.env,
    'workflows',
    'ask.md',
    '---\nname: ask\nsteps:\n  - kind: research\n  - kind: verify\n    via: spawn\n    loop: { back: resume source, rounds: 2 }\n---\n',
  );
  await call('agent_start', { name: 'ring', task: 't', kind: 'ask' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## For the main\n\nx\n') });
  const started = await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  expect(started.isError).toBe(false);
  expect(agent('ring-two').target).toBe('ring');
  const brief = (await call('agent_brief', { name: 'ring-two' })).text;
  expect(brief).toContain(agent('ring').reportPath!);
  expect(brief).not.toContain('(missing)');
  expect(carnet.status.agent(agent('ring'))).toMatchObject({
    status: 'review',
    awaiting: 'ring-two',
  });
  expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).toContain(
    'TARGET_HELD',
  );

  await checkerDone('Dig deeper.');
  const sent = await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  expect(sent.text).toContain('round 1 of 2 sent back');
  expect(agent('ring').status).toBe('running');
  await call('agent_done', { name: 'ring', report_path: report('ring', '## For the main\n\ny\n') });
  expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).toContain(
    'TARGET_HELD',
  );
  expect(
    (await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' })).isError,
  ).toBe(false);

  await call('agent_step', { name: 'ring-two', step: 'dropped' });
  expect(carnet.status.held(SESSION).size).toBe(0);
  expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).not.toContain(
    'TARGET_HELD',
  );
});

test('launch.suggest and a later round name the read-only target', async () => {
  definition(
    carnet.env,
    'workflows',
    'ask.md',
    '---\nname: ask\nsteps:\n  - kind: research\n  - kind: verify\n    via: spawn\n    loop: { back: resume source, rounds: 2 }\n---\n',
  );
  await call('agent_start', { name: 'ring', task: 't', kind: 'ask' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## For the main\n\nx\n') });
  const suggestion = carnet.suggestLaunch(
    SESSION,
    { task: 't', workflowRun: 1 },
    { forkUnavailable: null },
  );
  expect(suggestion.problems).toEqual([]);
  await call('agent_start', { name: 'ring-two', task: 't', workflow_run: 1 });
  await checkerDone('Dig deeper.');
  await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## For the main\n\ny\n') });
  const resumed = await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' });
  expect(resumed.isError).toBe(false);
  expect(loopAgain(carnet, agent('ring-two'), runStepOf(carnet, agent('ring-two'))!)).toContain(
    agent('ring').reportPath!,
  );
});

test('a loop step refuses a read-only target that is not the step before', async () => {
  definition(
    carnet.env,
    'workflows',
    'ask.md',
    '---\nname: ask\nsteps:\n  - kind: research\n  - kind: verify\n    via: spawn\n    loop: { back: resume source, rounds: 2 }\n---\n',
  );
  await call('agent_start', { name: 'other', task: 't', kind: 'research' });
  await call('agent_done', { name: 'other', report_path: report('other', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring', task: 't', kind: 'ask' });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## For the main\n\nx\n') });
  const started = await call('agent_start', {
    name: 'ring-two',
    task: 't',
    workflow_run: 1,
    target: 'other',
  });
  expect(started.isError).toBe(true);
  expect(started.text).toContain('isolated space');
});

test('a held loop target put off until an agent keeps the loop hold in blockedOn', async () => {
  await startPair();
  await call('agent_start', { name: 'other', task: 't', kind: 'implement', isolated: '/wt/other' });
  carnet.agents.update(SESSION, 'ring', { status: 'apply' });
  carnet.agents.later(SESSION, 'ring', 'other');
  expect(carnet.status.agent(agent('ring'))).toMatchObject({
    blocked: true,
    awaiting: 'ring-two',
    blockedOn: 'ring-two',
    later: 'after',
    laterAfter: 'other',
  });
});
