import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addJobSteps, updateJobStep } from '@rucher/carnet';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { launchFixes } from '../src/index.ts';
import { bindLead } from '../src/mcp/lead.ts';
import { toolsFor } from '../src/mcp/tools.ts';
import { startReadySteps } from '../src/scheduler.ts';
import { type Fixture, makeFixture, SESSION } from './apply-fixture.ts';
import { tempDirectory } from './helpers.ts';

// Real repos and worktrees.
vi.setConfig({ testTimeout: 30_000 });

const fixtures: Fixture[] = [];
afterEach(() => {
  for (const made of fixtures.splice(0)) made.dispose();
});

const index = (ids: string[]) =>
  `version: 1\nrevision: 1\nentries:\n${ids.map((id) => `  - path: ${id}.md\n    description: "${id}"\n    type: feature\n`).join('')}`;

function setup({ spec = true } = {}) {
  const made = makeFixture(['api'], undefined, true);
  fixtures.push(made);
  const carnet = made.store.workspace('shop');
  carnet.sessions.attach(SESSION, { kind: 'server' });
  const folder = tempDirectory('spec-');
  const entries = (ids: string[]) => {
    for (const id of ids) writeFileSync(join(folder, `${id}.md`), `# ${id}\n\nRules.\n`);
    writeFileSync(join(folder, 'rucher-index.yaml'), index(ids));
  };
  entries(['cart', 'pay', 'ship', 'tax']);
  if (spec) carnet.specs.add(SESSION, { path: folder });

  const refs = (name: string) =>
    carnet
      .brief(SESSION, name)
      .parts.flatMap((part) => (part.specRef ? [part.specRef] : []))
      .sort();
  const agentOf = (id: string, job = 1) => {
    const row = carnet.steps.list(job).find(({ step }) => step.id === id)!;
    return carnet.agents.byId(row.agentId!)!.name;
  };
  const handIn = (name: string, findings?: string) => {
    const path = join(made.root, `${name}.md`);
    writeFileSync(path, '## Done\n\n- x\n\n## Verdict\n\nSee.\n');
    carnet.agents.finishWith(SESSION, name, {
      reportPath: path,
      ...(findings ? { findings: [{ severity: 'to_fix' as const, text: findings }] } : {}),
    });
  };
  const next = () => startReadySteps(carnet, SESSION, {});
  const plan = (steps: unknown[]) => {
    const started = carnet.jobs.start(SESSION, {
      title: 'Cart work',
      steps,
      handover: { words: 'do it', source: 'message' },
      brief: 'Lead the cart work.',
    });
    expect(started.result).not.toHaveProperty('problems');
    next();
  };
  return {
    carnet,
    entries,
    refs,
    agentOf,
    handIn,
    next,
    plan,
    apply: (name: string) => made.apply(name),
  };
}

const step = (id: string, kind: string, refs?: string[], more: object = {}) => ({
  id,
  title: `Step ${id}`,
  kind,
  brief: { goal: `Goal ${id}`, why: 'w', done: 'd', ...(refs ? { refs } : {}) },
  ...more,
});

const build = step('s1', 'implement', ['cart']);
const review = step('r1', 'review', ['pay'], { target: 's1' });

test('a review step of a plan gets the refs of the step it is about, without doubles', () => {
  const t = setup();
  t.plan([build, step('r1', 'review', ['pay', 'cart'], { target: 's1' })]);
  t.handIn(t.agentOf('s1'));
  t.next();

  expect(t.refs(t.agentOf('r1'))).toEqual(['cart', 'pay']);
});

test('a loop that sends work back keeps the refs on both sides', () => {
  const t = setup();
  t.plan([
    build,
    step('r1', 'review', undefined, { target: 's1', loop: { back: 's1', rounds: 2 } }),
  ]);
  t.handIn(t.agentOf('s1'));
  t.next();
  t.handIn(t.agentOf('r1'), 'rename it');
  t.carnet.findings.decideAndClose(SESSION, t.agentOf('r1'), [{ n: 1, decision: 'sent' }]);

  expect(t.refs(t.agentOf('s1'))).toEqual(['cart']);
  expect(t.refs(t.agentOf('r1'))).toEqual(['cart']);
});

test('a reviewer promoted to fix keeps the reviewed refs', () => {
  const t = setup();
  t.plan([build, review]);
  t.handIn(t.agentOf('s1'));
  t.next();
  const reviewer = t.agentOf('r1');
  t.handIn(reviewer, 'rename it');
  t.carnet.findings.decideAndClose(SESSION, reviewer, [{ n: 1, decision: 'promoted' }]);
  const { agent } = t.carnet.agents.promoteWith(SESSION, reviewer, {
    kind: 'implement',
    mission: 'Fix it.',
  });

  expect(t.refs(agent.name)).toEqual(['cart', 'pay']);
});

test('a fix launched from findings gets the reviewed refs', () => {
  const t = setup();
  t.plan([build, review]);
  t.handIn(t.agentOf('s1'));
  t.next();
  const reviewer = t.agentOf('r1');
  t.handIn(reviewer, 'rename it');
  const decided = t.carnet.findings.decideAndClose(SESSION, reviewer, [
    { n: 1, decision: 'spawned', agent: 'fix-cart', kind: 'implement' },
  ]);
  launchFixes(t.carnet, SESSION, decided, [{ n: 1, decision: 'spawned' }], {
    forkUnavailable: null,
  });

  expect(t.refs('fix-cart')).toEqual(['cart', 'pay']);
});

// Steps given to agents by hand, to reach the shapes a run takes long to come to.
function held(
  t: ReturnType<typeof setup>,
  steps: ReturnType<typeof step>[],
  holder: Record<string, string>,
) {
  const { carnet } = t;
  const job = carnet.jobs.open(SESSION, 'By hand').id;
  addJobSteps(carnet['ctx'], SESSION, job, steps as never);
  for (const [id, name] of Object.entries(holder)) {
    const agent = carnet.agents.create(SESSION, {
      name,
      task: id,
      kind: 'research',
      job,
      mission: 'Look.',
    }).agent;
    updateJobStep(carnet['ctx'], SESSION, job, id, { status: 'running', agentId: agent.id });
  }
  return job;
}

test('a carried-on fix and a review of several steps get their refs', () => {
  const t = setup();
  held(
    t,
    [
      build,
      step('s2', 'implement', ['ship']),
      review,
      step('f1', 'implement', ['tax'], { continue: 'r1' }),
      step('s3', 'implement', undefined, { continue: 's1' }),
      step('all', 'review', undefined, { target: 'job' }),
      step('read', 'review', undefined, { target: 'main:HEAD~1..HEAD', deps: ['s1', 's2'] }),
    ],
    { f1: 'mend', s3: 'later', all: 'whole', read: 'landed' },
  );

  expect(t.refs('mend')).toEqual(['cart', 'pay', 'tax']);
  expect(t.refs('later')).toEqual([]);
  expect(t.refs('whole')).toEqual(['cart', 'pay', 'ship', 'tax']);
  expect(t.refs('landed')).toEqual(['cart', 'ship']);
});

const ship = step('s2', 'implement', ['ship']);
const verify = step('v1', 'verify', undefined, { deps: ['s1', 's2'] });

test('a verify step gets the refs of the steps it checks, and so does its fix', async () => {
  const t = setup();
  t.plan([build, ship, verify]);
  for (const name of [t.agentOf('s1'), t.agentOf('s2')]) {
    t.handIn(name);
    await t.apply(name);
  }
  t.next();
  const verifier = t.agentOf('v1');
  expect(t.refs(verifier)).toEqual(['cart', 'ship']);

  t.handIn(verifier, 'rename it');
  t.carnet.findings.decideAndClose(SESSION, verifier, [
    { n: 1, decision: 'spawned', agent: 'fix-cart', kind: 'implement' },
  ]);
  t.carnet.agents.create(SESSION, {
    name: 'fix-cart',
    task: 'Fix',
    kind: 'implement',
    job: 1,
    mission: 'Fix it.',
    attachments: [{ type: 'findings', review: verifier, n: [1] }],
  });
  expect(t.refs('fix-cart')).toEqual(['cart', 'ship']);
});

test('a review of a range gets what the steps it comes after are about', () => {
  const t = setup();
  const range = { target: 'main:HEAD~1..HEAD' };
  held(
    t,
    [build, ship, review, verify, step('m1', 'review', undefined, { ...range, deps: ['r1'] })],
    { m1: 'landed' },
  );

  expect(t.refs('landed')).toEqual(['cart', 'pay']);
});

test('the refs are those of the step as it is amended, and a piece gone since is shown', () => {
  const t = setup();
  t.plan([build, review]);
  t.entries(['pay', 'ship']);
  t.handIn(t.agentOf('s1'));
  t.next();

  expect(t.carnet.brief(SESSION, t.agentOf('r1')).parts).toContainEqual(
    expect.objectContaining({ specRef: 'cart', missing: true }),
  );

  const job = held(t, [build, review], { r1: 'check' });
  // What an amendment writes.
  t.carnet['ctx'].db
    .prepare("UPDATE job_steps SET definition = ? WHERE job = ? AND id = 's1'")
    .run(JSON.stringify(step('s1', 'implement', ['ship'])), job);
  expect(t.refs('check')).toEqual(['pay', 'ship']);
});

function led(t: ReturnType<typeof setup>) {
  t.plan([
    build,
    step('s2', 'implement', ['pay'], { deps: ['s1'] }),
    step('s3', 'implement', undefined, { deps: ['s1'] }),
    step('r1', 'review', ['tax'], { target: 's1' }),
    step('v1', 'verify', undefined, { deps: ['s1', 's2'] }),
  ]);
  const lead = t.carnet.agents.list(SESSION).find((agent) => agent.role === 'orchestrator')!;
  const tool = toolsFor('server').find((one) => one.name === 'agent_create')!;
  const launch = (name: string, more: object = {}) => {
    const args = { name, task: 'Fix', kind: 'implement', mission: 'Fix it.', ...more };
    bindLead(t.carnet, lead, tool, args);
    tool.run(t.carnet, SESSION, args as never, () => SESSION, undefined, lead.id);
    return t.refs(name);
  };
  return launch;
}

const doc = (path: string) => ({ type: 'doc', path });

test('an orchestrator fix outside the plan says what it is about', () => {
  const t = setup();
  const launch = led(t);
  const built = t.agentOf('s1');

  expect(() => launch('bare')).toThrow(/the step.*spec pieces.*target none/);
  expect(t.carnet.agents.get(SESSION, 'bare')).toBeUndefined();
  expect(launch('by-step', { target: 's1' })).toEqual(['cart']);
  expect(launch('by-pending', { target: 's2' })).toEqual(['pay']);
  expect(launch('by-agent', { target: built })).toEqual(['cart']);
  expect(launch('no-refs', { target: 's3' })).toEqual([]);
  expect(launch('by-reader', { target: 'r1' })).toEqual(['cart', 'tax']);
  expect(launch('by-checker', { target: 'v1' })).toEqual(['cart', 'pay']);

  // Another job's agent under a step's id does not take the step's place.
  t.carnet.agents.create(SESSION, { name: 's2', task: 'x', kind: 'research', mission: 'Look.' });
  expect(launch('by-taken-id', { target: 's2' })).toEqual(['pay']);

  expect(launch('by-piece', { attachments: [doc('ship')] })).toEqual(['ship']);
  expect(launch('by-none', { target: 'none' })).toEqual([]);
  expect(launch('joined', { target: 's1', attachments: [doc('cart'), doc('tax')] })).toEqual([
    'cart',
    'tax',
  ]);
  expect(launch('reader', { kind: 'research' })).toEqual([]);

  // Last: a step that gets ready takes the next launch of its kind.
  t.handIn(built);
  t.next();
  const reviewer = t.agentOf('r1');
  t.handIn(reviewer, 'rename it');
  t.carnet.findings.decideAndClose(SESSION, reviewer, [
    { n: 1, decision: 'spawned', agent: 'by-number', kind: 'implement' },
  ]);
  const { id } = t.carnet.agents.require(SESSION, reviewer);
  const attachments = [{ type: 'findings', review: id, n: [1] }];
  expect(launch('by-number', { attachments })).toEqual(['cart', 'tax']);
});

test('no refusal without a spec, nor for a session or a person', () => {
  expect(led(setup({ spec: false }))('bare')).toEqual([]);

  const t = setup();
  led(t);
  const built = t.agentOf('s1');
  t.handIn(built);
  t.carnet.agents.create(SESSION, {
    name: 'second-look',
    task: 'Review',
    kind: 'review',
    target: built,
    job: 1,
    mission: 'Review it.',
    attachments: [{ type: 'doc', path: 'tax' }],
  });
  expect(t.refs('second-look')).toEqual(['cart', 'tax']);
  expect(() =>
    t.carnet.agents.create(SESSION, {
      name: 'by-hand',
      task: 'Fix',
      kind: 'implement',
      job: 1,
      mission: 'Fix it.',
      isolated: false,
    }),
  ).not.toThrow();
});
