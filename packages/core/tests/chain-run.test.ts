import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createCarnetServer } from '../../mcp/src/index.ts';
import { makeCarnet, SESSION } from './helpers.ts';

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

const VERIFY_KIND = [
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

beforeEach(async () => {
  const made = makeCarnet();
  carnet = made.carnet;
  root = made.root;
  const directory = join(rucherPaths(carnet.env).config, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'verify.md'), VERIFY_KIND);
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
const steps = () =>
  carnet.db
    .prepare('SELECT status, round FROM job_steps WHERE job = 1 ORDER BY position')
    .all() as { status: string; round: number }[];
const TARGET = { name: 'ring', task: 't', kind: 'implement', isolated: '/wt/ring' };

test('a chain with a findings loop runs to its end: one gesture per step, the target held, rounds counted', async () => {
  const started = await call('agent_start', {
    ...TARGET,
    then: [{ kind: 'review', via: 'spawn', loop: { rounds: 2 } }],
  });
  expect(started.isError).toBe(false);
  expect(carnet.status.agent(agent('ring')).step).toMatchObject({ workflow: 'implement-review' });
  expect(carnet.runs.list(SESSION)).toEqual([]);
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });

  const gesture = (await call('agent_report', { name: 'ring' })).text;
  expect(gesture).toContain('**Spawn review (Recommended):**');
  expect(gesture).toContain('`job: 1`');

  await call('agent_start', {
    name: 'ring-check',
    task: 't',
    kind: 'review',
    job: 1,
    mission: 'm',
  });
  expect(agent('ring-check')).toMatchObject({ kind: 'review', target: 'ring' });
  expect(carnet.status.agent(agent('ring-check')).step).toMatchObject({ index: 1, of: 2 });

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
    expect((await call('agent_promote', { name: 'ring', kind: 'plan' })).text).toContain(
      'TARGET_HELD',
    );
    expect((await call('agent_step', { name: 'ring', step: 'applying' })).text).toContain(
      'TARGET_HELD',
    );
    await call('agent_step', { name: 'ring', step: 'answered', next: 'running' });
    await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- y') });
    await call('agent_step', { name: 'ring-check', step: 'answered', next: 'running' });
  }

  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nClean'),
    findings: [{ severity: 'suggestion', text: 'rename' }],
  });
  await call('review_decide', { name: 'ring-check', decisions: [{ n: 1, decision: 'fix' }] });
  const last = await call('review_decide', {
    name: 'ring-check',
    decisions: [{ n: 1, decision: 'fixed' }],
  });
  expect(last.text).toContain('Job 1 done');
  expect(steps()).toEqual([
    { status: 'handed-in', round: 0 },
    { status: 'done', round: 2 },
  ]);
  expect(carnet.status.held(SESSION).size).toBe(0);
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(false);
});

test('a chain with a generic loop on a report kind runs to its end', async () => {
  await call('agent_start', {
    ...TARGET,
    then: [{ kind: 'verify', via: 'spawn', loop: { rounds: 1 } }],
  });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', { name: 'ring-two', task: 't', kind: 'verify', job: 1 });
  expect(agent('ring-two')).toMatchObject({ kind: 'verify', target: 'ring' });

  await call('agent_done', {
    name: 'ring-two',
    report_path: report('check', '## For the main\n\nNo index.\n'),
  });
  const sent = await call('agent_step', { name: 'ring-two', step: 'sent_back' });
  expect(sent.text).toContain('round 1 of 1 sent back');
  expect(steps()[1]).toEqual({ status: 'handed-in', round: 1 });
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).text).toContain(
    'TARGET_HELD',
  );

  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- index') });
  await call('agent_step', { name: 'ring-two', step: 'answered', next: 'running' });
  await call('agent_done', {
    name: 'ring-two',
    report_path: report('check', '## For the main\n\nGood.\n'),
  });
  const spent = (await call('agent_report', { name: 'ring-two' })).text;
  expect(spent).not.toContain('sent_back');
  expect((await call('agent_step', { name: 'ring-two', step: 'sent_back' })).isError).toBe(true);

  await call('agent_step', { name: 'ring-two', step: 'dropped' });
  expect(steps()[1]).toEqual({ status: 'done', round: 1 });
  expect((await call('agent_step', { name: 'ring', step: 'applying' })).isError).toBe(false);
});

test('a chain refuses a then on a workflow, and writes steps instead of a run', async () => {
  const refused = await call('agent_start', {
    ...TARGET,
    kind: 'feature',
    then: [{ kind: 'review', via: 'spawn' }],
  });
  expect(refused.text).toContain('INVALID_WORKFLOW');
  await call('agent_start', { ...TARGET, then: [{ kind: 'review', via: 'spawn' }] });
  expect(steps()).toHaveLength(2);
  expect(carnet.runs.list(SESSION)).toEqual([]);
});

test('the plan of an agent launched with a then hands in s1 and s2 and is approved', async () => {
  const then = [{ kind: 'implement', via: 'promote' }];
  const started = await call('agent_start', { name: 'csv', task: 't', kind: 'plan', then });
  expect(started.isError).toBe(false);
  const brief = 'brief: { goal: g, why: w, done: d }';
  const block = ['s1', 's2']
    .map((id) => `  - { id: ${id}, title: t, kind: implement, ${brief} }`)
    .join('\n');
  const path = report(
    'csv',
    `## Understanding\n\nu\n\n## Plan\n\n\`\`\`yaml\nsteps:\n${block}\n\`\`\`\n`,
  );
  const done = await call('agent_done', { name: 'csv', report_path: path });
  expect(done.text).not.toContain('cannot be approved');

  expect(carnet.plans.approve(SESSION, 'csv', 1, { forkUnavailable: null }).steps).toBe(2);
  expect(carnet.steps.list(agent('csv').job!).map(({ step }) => step.id)).toEqual([
    'then-1',
    's1',
    's2',
  ]);
});
