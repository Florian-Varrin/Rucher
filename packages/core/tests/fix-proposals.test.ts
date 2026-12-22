import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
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
