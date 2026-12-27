import { globalConfigPath } from '@rucher/config';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { beforeEach, expect, test } from 'vite-plus/test';
import type { ChainStep } from '@rucher/protocol';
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

const review = (loop: NonNullable<ChainStep['loop']>): ChainStep => ({
  kind: 'review',
  via: 'spawn',
  loop,
});
const agent = (name: string) => carnet.agents.require(SESSION, name);
const chain = (name = 'ring-check') => carnet.steps.placeOf(agent(name))?.run;

test('a loop sends back at most its rounds, then the next step takes the open findings', async () => {
  await call('agent_start', {
    name: 'ring',
    task: 't',
    kind: 'implement',
    then: [review({ rounds: 2 }), { kind: 'implement', via: 'spawn' }],
    isolated: '/wt/ring',
  });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', {
    name: 'ring-check',
    task: 't',
    kind: 'review',
    job: 1,
    mission: 'm',
  });
  const reviewer = agent('ring-check').id;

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
    expect(agent('ring-check').id).toBe(reviewer);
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
  expect(exit.text).toContain('Job 1 goes on with its next step:');
  expect(exit.text).toContain('**Spawn implement:**');
  expect(chain()).toMatchObject({ status: 'running', reviewRounds: 2, stepIndex: 1 });

  await call('agent_start', {
    name: 'ring-polish',
    task: 't',
    kind: 'implement',
    job: 1,
    isolated: false,
  });
  const next = agent('ring-polish');
  expect(next.attachments).toEqual([{ type: 'findings', review: reviewer, n: [2] }]);
  expect(chain()).toMatchObject({ stepIndex: 2, agentId: next.id, reviewRounds: 0 });
  expect(carnet.brief(SESSION, 'ring-polish').parts.map((part) => part.title)).toContain(
    'Findings 2 of ring-check',
  );
});

async function loopOnce(loop: NonNullable<ChainStep['loop']>): Promise<number> {
  await call('agent_start', {
    name: 'ring',
    task: 't',
    kind: 'implement',
    then: [review(loop)],
    isolated: '/wt/ring',
    base_commit: 'b1',
  });
  await call('agent_done', { name: 'ring', report_path: report('ring', '## Done\n\n- x') });
  await call('agent_start', {
    name: 'ring-check',
    task: 't',
    kind: 'review',
    job: 1,
    mission: 'm',
  });
  return agent('ring-check').id;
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
  await loopOnce({});
  expect(await sendBackRound()).toContain('round 1 of 1 sent back');
  await call('agent_done', {
    name: 'ring-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'blocking', text: 'again' }],
  });
  expect((await call('review_findings', { name: 'ring-check' })).text).not.toContain('send back');
});

test('loop rounds spent with findings open: the reviewer keeps them and is promoted in the implementer worktree', async () => {
  const reviewer = await loopOnce({ rounds: 1, exhausted: 'promote implement' });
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
  expect(kept.text).not.toContain('next step');
  expect(agent('ring-check').status).toBe('review');
  expect((await call('agent_report', { name: 'ring-check' })).text).toContain(
    'The triage kept findings for ring-check to fix itself',
  );

  const promoted = await call('agent_promote', { name: 'ring-check', kind: 'implement' });
  expect(promoted.text).toContain('ring-check-2 started as implement, from review ring-check');
  expect(promoted.text).toContain('job 1 done: ring-check-2 fixes what its loop left');
  expect(promoted.text).toContain('ring dropped: its worktree goes on here');
  expect(agent('ring-check-2')).toMatchObject({
    kind: 'implement',
    isolatedSpace: '/wt/ring',
    providerData: { baseCommit: 'b1' },
  });
  expect(carnet.agents.get(SESSION, 'ring-check')?.status).toBe('closed');
  expect(carnet.agents.get(SESSION, 'ring')?.status).toBe('closed');
  expect(chain()?.status).toBe('done');
  expect(agent('ring-check-2').attachments).toContainEqual({
    type: 'findings',
    review: reviewer,
    n: [1],
  });
  expect(carnet.brief(SESSION, 'ring-check-2').parts.map((part) => part.title)).toContain(
    'Findings 1 of ring-check',
  );
});

test('a loop that ends clean never takes its exhausted step', async () => {
  await loopOnce({ rounds: 1, exhausted: 'promote implement' });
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
  expect(chain()?.status).toBe('done');
  expect(agent('ring')).toMatchObject({ kind: 'implement' });
});

test('closing the implementer lets the loop reviewer resume', async () => {
  await call('agent_start', {
    name: 'cart',
    task: 't',
    kind: 'implement',
    then: [review({ rounds: 2 })],
    isolated: '/wt/cart',
  });
  await call('agent_done', { name: 'cart', report_path: report('cart', '## Done\n\n- cart') });
  await call('agent_start', {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    job: 1,
    mission: 'm',
  });
  await call('agent_done', {
    name: 'cart-check',
    report_path: report('check', '## Verdict\n\nNeeds rework'),
    findings: [{ severity: 'to_fix', text: 'no index' }],
  });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'fix' }] });
  await call('review_decide', { name: 'cart-check', decisions: [{ n: 1, decision: 'sent' }] });
  const reviewer = () => agent('cart-check');
  expect(reviewer()).toMatchObject({ blockedOn: 'cart' });
  expect(chain('cart-check')!.status).toBe('looping');

  for (const step of ['applying', 'applied', 'committed'] as const) {
    const refused = await call('agent_step', { name: 'cart', step, commit: 'abc123' });
    expect(refused.text).toContain('TARGET_HELD');
  }
  expect(agent('cart').status).toBe('apply');
  expect((await call('agent_report', { name: 'cart-check' })).text).toContain(
    'Nothing to do here until then',
  );

  await call('agent_step', { name: 'cart', step: 'dropped' });
  expect(agent('cart').status).toBe('closed');
  expect(reviewer()).toMatchObject({ status: 'review', blockedOn: 'cart' });
  expect(chain('cart-check')!.status).toBe('looping');
  const resumed = (await call('agent_report', { name: 'cart-check' })).text;
  expect(resumed).toContain('Ask with `AskUserQuestion`');
  expect(resumed).toContain(
    "**Back to cart-check (Recommended):** the step's loop, round 1 of 2 sent back",
  );
  expect(resumed).toContain('**Close:**');
  expect(resumed).toContain('**Later:**');
  expect(resumed).not.toContain('Nothing to do here until then');

  await call('agent_step', { name: 'cart-check', step: 'answered', next: 'running' });
  expect(reviewer().status).toBe('running');
  expect(reviewer().blockedOn).toBeNull();
  expect(chain('cart-check')!.status).toBe('running');
});
