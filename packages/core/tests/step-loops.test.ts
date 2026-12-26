import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rucherPaths } from '@rucher/system';
import { expect, test } from 'vite-plus/test';
import { archiveSession, type Carnet } from '../src/index.ts';
import { nextOptions } from '../src/next-options.ts';
import { SESSION, withSession } from './helpers.ts';

const VERIFY_KIND = `---
abbr: vf
mode: fork
access: read-only
target: required
produces: [report]
supervisor: [read]
then: [inject, resume source, none]
---

Check the work of your target.
`;

const review = { kind: 'review', via: 'spawn', loop: { rounds: 2 } } as const;

function setup() {
  const { carnet, root } = withSession();
  const directory = join(rucherPaths(carnet.env).config, 'kinds');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'verify.md'), VERIFY_KIND);
  let count = 0;
  const done = (name: string, findings?: string) => {
    const path = join(root, `${name}-${(count += 1)}.md`);
    writeFileSync(path, '## Done\n\n- x\n\n## Verdict\n\nSee.\n');
    carnet.agents.finishWith(SESSION, name, {
      reportPath: path,
      ...(findings ? { findings: [{ severity: 'blocking', text: findings }] } : {}),
    });
  };
  const ring = () =>
    carnet.agents.create(SESSION, {
      name: 'ring',
      task: 't',
      kind: 'implement',
      isolated: '/wt/ring',
      then: [review],
    }).agent;
  const check = () =>
    carnet.agents.create(SESSION, {
      name: 'ring-check',
      task: 't',
      kind: 'review',
      job: 1,
      mission: 'm',
    }).agent;
  const reworking = () => {
    ring();
    done('ring');
    check();
    done('ring-check', 'bug');
    carnet.findings.decideAndClose(SESSION, 'ring-check', [{ n: 1, decision: 'sent' }]);
  };
  const report = join(root, 'review.md');
  writeFileSync(report, '## Verdict\n\nSee.\n');
  return { carnet, done, ring, check, reworking, report };
}

const statuses = (carnet: Carnet) => carnet.steps.list(1).map((step) => step.status);

test('while the target reworks, nothing takes the reviewer out of its loop', () => {
  const { carnet, reworking } = setup();
  reworking();
  carnet.agents.step(SESSION, { name: 'ring', step: 'answered', next: 'running' });
  const refusals = [
    () => carnet.agents.promoteWith(SESSION, 'ring-check', { kind: 'implement' }),
    () => carnet.agents.promoteWith(SESSION, 'ring-check', { kind: 'implement', target: 'main' }),
    () =>
      carnet.agents.create(SESSION, {
        name: 'second',
        task: 't',
        kind: 'verify',
        target: 'ring-check',
        mission: 'm',
      }),
    () => carnet.agents.step(SESSION, { name: 'ring-check', step: 'applying' }),
  ];
  for (const refused of refusals) {
    expect(refused).toThrow(/ring-check is held by ring: job 1 loops, round 1 of 2/);
  }
  expect(carnet.agents.modify(SESSION, 'ring-check', 'also check the logs').agent.status).toBe(
    'running',
  );
  for (const refused of refusals) expect(refused).toThrow(/held by ring/);
});

test('while the reviewer reviews, nothing takes the target out of its loop', () => {
  const { carnet, done, ring, check } = setup();
  ring();
  done('ring');
  check();
  expect(() => carnet.agents.promoteWith(SESSION, 'ring', { kind: 'plan' })).toThrow(
    /ring is held by ring-check: job 1 loops, round 0 of 2/,
  );
  expect(() => carnet.agents.step(SESSION, { name: 'ring', step: 'applying' })).toThrow(/held/);
  expect(carnet.agents.modify(SESSION, 'ring', 'also log it').agent.status).toBe('running');
});

test('the steps of a job are written as its agents go, and it stays open while one is left', () => {
  const { carnet, done, ring, check } = setup();
  ring();
  expect(statuses(carnet)).toEqual(['running', 'pending']);
  done('ring');
  expect(statuses(carnet)).toEqual(['handed-in', 'pending']);
  check();
  expect(statuses(carnet)).toEqual(['handed-in', 'running']);
  carnet.agents.drop(SESSION, 'ring-check');
  expect(statuses(carnet)).toEqual(['handed-in', 'skipped']);
  carnet.agents.step(SESSION, { name: 'ring', step: 'applied' });
  expect(statuses(carnet)).toEqual(['applied', 'skipped']);
});

test('a job with a step left stays open when its last agent closes, until the session is archived', () => {
  const { carnet, done, ring } = setup();
  ring();
  done('ring');
  carnet.agents.step(SESSION, { name: 'ring', step: 'committed', commit: 'abc1234' });
  expect(statuses(carnet)).toEqual(['done', 'pending']);
  expect(carnet.jobs.list(SESSION, 'open')).toHaveLength(1);
  archiveSession(carnet, SESSION);
  expect(statuses(carnet)).toEqual(['done', 'skipped']);
  expect(carnet.jobs.list(SESSION, 'open')).toEqual([]);
});

test('a first step dropped before it handed in skips the ones that need it', () => {
  const { carnet, ring } = setup();
  ring();
  carnet.agents.drop(SESSION, 'ring');
  expect(statuses(carnet)).toEqual(['skipped', 'skipped']);
  expect(carnet.jobs.list(SESSION, 'open')).toEqual([]);
});

// As a `then` wrote it before a job had steps.
test('a workflow run already open goes on to its end, beside a job that has steps', () => {
  const { carnet, done } = setup();
  carnet.agents.startWith(
    SESSION,
    {
      name: 'old',
      task: 't',
      kind: 'implement',
      kindDef: carnet.kindDefinition('implement'),
      isolatedSpace: '/wt/old',
      job: carnet.jobs.open(SESSION, 'Old').id,
    },
    undefined,
    {
      workflow: {
        name: 'implement-review',
        layer: 'inline',
        steps: [
          { kind: 'implement' },
          { kind: 'review', via: 'spawn', loop: { back: 'resume source', rounds: 1 } },
        ],
        notes: '',
      },
      index: 0,
    },
  );
  done('old');
  carnet.agents.create(SESSION, { name: 'old-check', task: 't', workflowRun: 1, mission: 'm' });
  done('old-check', 'bug');
  carnet.findings.decideAndClose(SESSION, 'old-check', [{ n: 1, decision: 'sent' }]);
  expect(carnet.runs.get(1)).toMatchObject({ status: 'looping', reviewRounds: 1 });
  expect(() => carnet.agents.step(SESSION, { name: 'old', step: 'applying' })).toThrow(
    /workflow run 1 loops, round 1 of 1/,
  );
  done('old');
  carnet.agents.step(SESSION, { name: 'old-check', step: 'answered', next: 'running' });
  done('old-check', 'nit');
  carnet.findings.decideAndClose(SESSION, 'old-check', [{ n: 1, decision: 'fixed' }]);
  expect(carnet.runs.get(1)!.status).toBe('done');
  expect(carnet.steps.list(1)).toEqual([]);
});

const fix = { kind: 'implement', via: 'spawn' } as const;

// Round 1 sent back in a chain with a step after its loop.
function threeSteps() {
  const made = setup();
  const { carnet, done, check } = made;
  carnet.agents.create(SESSION, {
    name: 'ring',
    task: 't',
    kind: 'implement',
    isolated: '/wt/ring',
    then: [review, fix],
  });
  done('ring');
  check();
  carnet.agents.finishWith(SESSION, 'ring-check', {
    reportPath: made.report,
    findings: [
      { severity: 'blocking', text: 'bug' },
      { severity: 'to_fix', text: 'typo' },
    ],
  });
  carnet.findings.decideAndClose(SESSION, 'ring-check', [
    { n: 1, decision: 'sent' },
    { n: 2, decision: 'spawned', agent: 'spare', kind: 'implement' },
  ]);
  const launch = (name: string, extra: object) =>
    carnet.agents.create(SESSION, {
      name,
      task: 't',
      kind: 'implement',
      isolated: `/wt/${name}`,
      mission: 'm',
      ...extra,
    }).agent;
  return { ...made, launch };
}

test('the step after a loop waits for it, and an agent for a finding takes none', () => {
  const { carnet, done, launch } = threeSteps();
  const refused = () => launch('next', { job: 1 });
  expect(refused).toThrow('Job 1 loops: ring-check is resumed first');
  launch('spare', { attachments: [{ type: 'findings', review: 'ring-check', n: [2] }], job: 1 });
  launch('tied', { attachments: [{ type: 'deliverable', agent: 'ring', section: 'report' }] });
  expect(statuses(carnet)).toEqual(['running', 'handed-in', 'pending']);
  carnet.agents.step(SESSION, { name: 'ring', step: 'answered', next: 'running' });
  carnet.agents.modify(SESSION, 'ring-check', 'also the logs');
  done('ring-check');
  expect(refused).toThrow('resumed first');
  done('ring');
  launch('next', { job: 1 });
  expect(statuses(carnet)).toEqual(['handed-in', 'handed-in', 'running']);
});

test.each(['blocked', 'answer', 'discussing'] as const)(
  'a target %s during its rework still holds the reviewer',
  (status) => {
    const { carnet, done, reworking } = setup();
    reworking();
    carnet.agents.step(SESSION, { name: 'ring', step: 'answered', next: 'running' });
    carnet.agents.modify(SESSION, 'ring-check', 'also the logs');
    done('ring-check');
    carnet.agents.update(SESSION, 'ring', { status });
    expect(() => carnet.agents.promoteWith(SESSION, 'ring-check', { kind: 'implement' })).toThrow(
      /held by ring/,
    );
  },
);

test('a step that leaves the waiting reviewer keeps its round out, and Back offered', () => {
  const { carnet, done, reworking } = setup();
  reworking();
  carnet.agents.step(SESSION, { name: 'ring', step: 'answered', next: 'running' });
  carnet.agents.step(SESSION, { name: 'ring-check', step: 'answered' });
  expect(carnet.agents.require(SESSION, 'ring-check').blockedOn).toBe('ring');
  done('ring');
  const options = nextOptions(carnet, SESSION, carnet.agents.require(SESSION, 'ring'));
  expect(options.map((option) => option.type)).toContain('back');
});

test('a review of main takes no loop step while the agent it should read is open', () => {
  const { carnet, done, ring } = setup();
  ring();
  done('ring');
  const ofMain = (name: string) =>
    carnet.agents.create(SESSION, {
      name,
      task: 't',
      kind: 'review',
      job: 1,
      target: 'main',
      mission: 'm',
    });
  ofMain('ring-main');
  expect(statuses(carnet)).toEqual(['handed-in', 'pending']);
  carnet.agents.step(SESSION, { name: 'ring', step: 'committed', commit: 'abc1234' });
  ofMain('ring-after');
  expect(statuses(carnet)).toEqual(['done', 'running']);
});

test('a chain whose last step was applied and closed reads as done', () => {
  const { carnet, done, launch } = threeSteps();
  done('ring');
  carnet.agents.drop(SESSION, 'ring-check');
  launch('next', { job: 1 });
  done('next');
  carnet.agents.step(SESSION, { name: 'next', step: 'applied' });
  carnet.agents.drop(SESSION, 'next');
  const next = carnet.agents.require(SESSION, 'next');
  expect(carnet.steps.placeOf(next)!.run.status).toBe('done');
});

test('a target committed though a round was out is done, and one dropped is not', () => {
  for (const [end, status] of [
    ['committed', 'done'],
    ['dropped', 'skipped'],
  ] as const) {
    const { carnet, reworking } = setup();
    reworking();
    carnet.agents.drop(SESSION, 'ring-check');
    if (end === 'committed') {
      carnet.agents.step(SESSION, { name: 'ring', step: 'committed', commit: 'abc1234' });
    } else carnet.agents.drop(SESSION, 'ring');
    expect(carnet.agents.require(SESSION, 'ring').status).toBe('closed');
    expect(statuses(carnet)[0]).toBe(status);
  }
});
