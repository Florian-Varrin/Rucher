import { expect, test } from 'vite-plus/test';
import { type Carnet, launchFixes } from '../src/index.ts';
import type { TriageInput } from '../src/actions/findings.ts';
import { SESSION, withSession } from './helpers.ts';

// A closed review whose two findings wait for their agents, and the server's proposal to launch it.
function proposedFix(carnet: Carnet, planned = ['fix-cart', 'fix-cart']): number {
  carnet.agents.start(SESSION, { name: 'audit', task: 'Review', kind: 'review', target: 'main' });
  carnet.findings.replace(SESSION, 'audit', [
    { severity: 'blocking', text: 'expiry never set' },
    { severity: 'to_fix', text: 'rename the constant' },
  ]);
  carnet.agents.update(SESSION, 'audit', { status: 'review' });
  carnet.findings.decideAndClose(
    SESSION,
    'audit',
    planned.map((agent, index) => ({
      n: index + 1,
      decision: 'spawned' as const,
      agent,
      kind: 'research',
    })),
  );
  const { proposal } = carnet.launchProposals.request(SESSION, { instruction: 'Fix the carts' });
  carnet.launchProposals.ready(SESSION, proposal.id, {
    name: 'fix-cart',
    task: 'Fix the carts',
    kind: 'research',
    mode: 'cold',
    mission: 'Fix the carts',
    attachments: [{ type: 'findings', review: 'audit', n: [1, 2] }],
  });
  return proposal.id;
}

// The path of the main's agent_start.
const start = (carnet: Carnet, n: number[], name = 'fix-cart', review = 'audit') =>
  carnet.agents.startWith(SESSION, { name, task: 'Fix', kind: 'research' }, [
    { type: 'findings', review, n },
  ]);

test("the main's start of a fix consumes its proposal", () => {
  const { carnet } = withSession();
  const id = proposedFix(carnet);
  const agent = start(carnet, [1, 2]);
  expect(carnet.launchProposals.require(SESSION, id)).toMatchObject({
    status: 'launched',
    agentId: agent.id,
  });
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
});

test('a proposal whose findings another agent took is refused', () => {
  const { carnet } = withSession();
  const id = proposedFix(carnet);
  start(carnet, [1]);
  expect(carnet.launchProposals.require(SESSION, id).status).toBe('ready');
  expect(() => carnet.agents.create(SESSION, { proposal: id, name: 'fix-cart' })).toThrow(
    /Finding 1 of audit already has its agent, fix-cart: finding 2 of audit still has no agent: start one for it, then dismiss launch proposal/,
  );
});

test('a proposal is consumed once successive agents took all its findings', () => {
  const { carnet } = withSession();
  const id = proposedFix(carnet, ['fix-cart', 'fix-names']);
  start(carnet, [1]);
  expect(carnet.launchProposals.require(SESSION, id).status).toBe('ready');
  const last = start(carnet, [2], 'fix-names');
  expect(carnet.launchProposals.require(SESSION, id)).toMatchObject({
    status: 'launched',
    agentId: last.id,
  });
});

test('a proposal with findings of two reviews waits for both', () => {
  const { carnet } = withSession();
  proposedFix(carnet);
  carnet.agents.start(SESSION, { name: 'scan', task: 'Review', kind: 'review', target: 'main' });
  carnet.findings.replace(SESSION, 'scan', [{ severity: 'to_fix', text: 'log the failure' }]);
  carnet.agents.update(SESSION, 'scan', { status: 'review' });
  carnet.findings.decideAndClose(SESSION, 'scan', [
    { n: 1, decision: 'spawned', agent: 'fix-log', kind: 'research' },
  ]);
  const { proposal } = carnet.launchProposals.request(SESSION, { instruction: 'Fix both' });
  carnet.launchProposals.ready(SESSION, proposal.id, {
    name: 'fix-both',
    task: 'Fix both',
    kind: 'research',
    mode: 'cold',
    mission: 'Fix both',
    attachments: [
      { type: 'findings', review: 'audit', n: [1, 2] },
      { type: 'findings', review: 'scan', n: [1] },
    ],
  });
  start(carnet, [1, 2]);
  expect(carnet.launchProposals.require(SESSION, proposal.id).status).toBe('ready');
  expect(() => carnet.agents.create(SESSION, { proposal: proposal.id, name: 'fix-both' })).toThrow(
    /Findings 1, 2 of audit already have their agent, fix-cart: finding 1 of scan still has no agent/,
  );
  start(carnet, [1], 'fix-log', 'scan');
  expect(carnet.launchProposals.require(SESSION, proposal.id).status).toBe('launched');
});

// Finding 1 is spawned under a name already taken, so it becomes a proposal; 2 is deferred.
function firstRound() {
  const { carnet } = withSession();
  carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
  carnet.agents.start(SESSION, { name: 'busy', task: 't', kind: 'research' });
  carnet.agents.start(SESSION, { name: 'audit', task: 'Review', kind: 'review', target: 'main' });
  carnet.findings.replace(SESSION, 'audit', [
    { severity: 'blocking', text: 'expiry never set' },
    { severity: 'to_fix', text: 'rename the constant' },
  ]);
  carnet.agents.update(SESSION, 'audit', { status: 'review' });
  const decide = (decisions: TriageInput[]) =>
    launchFixes(
      carnet,
      SESSION,
      carnet.findings.decideAndClose(SESSION, 'audit', decisions),
      decisions,
      { forkUnavailable: null },
    );
  const { proposals } = decide([
    { n: 1, decision: 'spawned', agent: 'busy', kind: 'research' },
    { n: 2, decision: 'deferred' },
  ]);
  expect(proposals).toHaveLength(1);
  return { carnet, decide, proposal: proposals[0]! };
}

test('a later round makes no second proposal for a finding an open one carries', () => {
  const { carnet, decide, proposal } = firstRound();
  expect(decide([{ n: 2, decision: 'ignored', reason: 'no' }]).proposals).toEqual([]);
  expect(carnet.launchProposals.open(SESSION).map((open) => open.id)).toEqual([proposal]);
});

test('a dismissed proposal does not come back with a later round', () => {
  const { carnet, decide, proposal } = firstRound();
  carnet.launchProposals.dismiss(SESSION, proposal);
  expect(decide([{ n: 2, decision: 'ignored', reason: 'no' }])).toMatchObject({
    launched: [],
    proposals: [],
  });
  expect(carnet.launchProposals.open(SESSION)).toEqual([]);
});

const spawn = (n: number, agent: string): TriageInput => ({
  n,
  decision: 'spawned',
  agent,
  kind: 'research',
});
const ignore = (n: number): TriageInput => ({ n, decision: 'ignored', reason: 'no' });

function handInAgain(carnet: Carnet) {
  carnet.findings.replace(SESSION, 'audit', [
    { severity: 'blocking', text: 'lock never released' },
    { severity: 'to_fix', text: 'log the failure' },
  ]);
}

const statusOf = (carnet: Carnet, id: number) => carnet.launchProposals.require(SESSION, id).status;

test('a new hand-in dismisses the open proposal, and its own findings are launched', () => {
  const { carnet, decide, proposal } = firstRound();
  handInAgain(carnet);
  expect(statusOf(carnet, proposal)).toBe('dismissed');
  const outcome = decide([spawn(1, 'fix-new'), ignore(2)]);
  expect(outcome).toMatchObject({ launched: ['fix-new'], proposals: [] });
  expect(statusOf(carnet, proposal)).toBe('dismissed');
});

test('a new hand-in planned for the same agent gets its own proposal', () => {
  const { carnet, decide, proposal } = firstRound();
  handInAgain(carnet);
  const { proposals } = decide([spawn(1, 'busy'), ignore(2)]);
  expect(proposals).toHaveLength(1);
  expect(proposals).not.toContain(proposal);
});

test('an old dismissed proposal holds back no new finding, decided over two calls', () => {
  const { carnet, decide, proposal } = firstRound();
  carnet.launchProposals.dismiss(SESSION, proposal);
  handInAgain(carnet);
  expect(decide([spawn(1, 'busy')])).toMatchObject({ launched: [], proposals: [] });
  expect(decide([ignore(2)]).proposals).toHaveLength(1);
});

test('spawning a finding again after a dismissal survives a pending call', () => {
  const { carnet, decide, proposal } = firstRound();
  carnet.launchProposals.dismiss(SESSION, proposal);
  const override = (decisions: TriageInput[]) =>
    carnet.findings.decideAndClose(SESSION, 'audit', decisions, true);
  expect(override([spawn(1, 'busy'), { n: 2, decision: 'fix' }]).outcome).toBe('pending');
  expect(decide([ignore(2)]).proposals).toHaveLength(1);
});

// The supervisor corrects decisions of the review, as the server does with override.
function correct(carnet: Carnet, decisions: TriageInput[]) {
  const result = carnet.findings.decideAndClose(SESSION, 'audit', decisions, true);
  return launchFixes(carnet, SESSION, result, decisions, { forkUnavailable: null });
}

test('an override to another agent launches it and dismisses the old proposal', () => {
  const { carnet, proposal } = firstRound();
  expect(correct(carnet, [spawn(1, 'fix-new')])).toMatchObject({
    launched: ['fix-new'],
    proposals: [],
  });
  expect(statusOf(carnet, proposal)).toBe('dismissed');
});

test('an override of one finding leaves the other one a proposal of its own', () => {
  const { carnet, decide } = firstRound();
  handInAgain(carnet);
  const first = decide([spawn(1, 'busy'), spawn(2, 'busy')]).proposals;
  expect(first).toHaveLength(1);
  const outcome = correct(carnet, [spawn(1, 'fix-new')]);
  expect(outcome.launched).toEqual(['fix-new']);
  expect(outcome.proposals).toHaveLength(1);
  expect(statusOf(carnet, first[0]!)).toBe('dismissed');
  expect(carnet.launchProposals.require(SESSION, outcome.proposals[0]!).fields).toMatchObject({
    name: 'busy',
    attachments: [{ type: 'findings', review: 'audit', n: [2] }],
  });
});

test('a new review of the same name neither consumes nor launches the old proposal', () => {
  const { carnet } = withSession();
  const id = proposedFix(carnet);
  carnet.agents.start(SESSION, { name: 'audit', task: 'Again', kind: 'review', target: 'main' });
  handInAgain(carnet);
  carnet.agents.update(SESSION, 'audit', { status: 'review' });
  carnet.findings.decideAndClose(SESSION, 'audit', [spawn(1, 'fix-cart'), spawn(2, 'fix-cart')]);
  expect(() => carnet.agents.create(SESSION, { proposal: id, name: 'fix-cart' })).toThrow(
    /is dismissed, not ready to launch/,
  );
  start(carnet, [1, 2]);
  expect(carnet.launchProposals.require(SESSION, id)).toMatchObject({
    status: 'dismissed',
    agentId: null,
  });
});
