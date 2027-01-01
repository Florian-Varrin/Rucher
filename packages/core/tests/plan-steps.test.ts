import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelInfo } from '@rucher/protocol';
import { describe, expect, test } from 'vite-plus/test';
import { checkPlan } from '../src/plan-check.ts';
import type { StepRunHost } from '../src/step-run.ts';
import { SESSION, withSession } from './helpers.ts';

const MODELS: ModelInfo[] = [
  { id: 'opus', resolved: 'claude-opus-5-6' },
  { id: 'sonnet', resolved: 'claude-sonnet-5-6' },
  { id: 'haiku', resolved: 'claude-haiku-5-5' },
];
const HOST: StepRunHost = {
  models: MODELS,
  efforts: (model) => (model === 'haiku' ? [] : ['low', 'medium', 'high']),
};

const BRIEF = 'brief: { goal: g, why: w, done: d }';
const step = (fields: string) => `  - { ${fields}, title: t, ${BRIEF} }`;
const plan = (...steps: string[]) => `## Plan\n\n\`\`\`yaml\nsteps:\n${steps.join('\n')}\n\`\`\`\n`;

const check = (content: string, host = HOST) =>
  checkPlan(withSession().carnet, SESSION, content, host);

// The line marked `# here`.
const marked = (content: string) =>
  content.split('\n').findIndex((line) => line.includes('# here')) + 1;

const s1 = step('id: s1, kind: implement');
const here = (text: string) => `${text} # here`;

const GOOD = plan(
  step('id: s1, kind: implement, run: { harness: claude-code, model: sonnet, effort: medium }'),
  step('id: s2, kind: implement, repos: [front]'),
  step('id: s3, kind: implement, deps: [s1, s2]'),
  step(
    'id: r3, kind: review, target: s3, loop: { back: s3, rounds: 3, exhausted: promote implement }',
  ),
  step('id: r4, kind: review, target: job'),
);

test('a plan of 5 steps on 3 waves passes', () => {
  const { steps, problems, warnings } = check(GOOD);
  expect({ problems, warnings }).toEqual({});
  expect(steps!.map(({ wave }) => wave)).toEqual([1, 1, 2, 2, 3]);
});

test('a plan without a steps block has neither steps nor problems', () => {
  expect(check('## Plan\n\n1. Add the client.\n')).toEqual({});
  expect(check('```yaml\nentries: []\n```\n')).toEqual({});
});

test('a load is read as its word or its number, under either key', () => {
  const { steps, problems } = check(
    plan(
      step('id: s1, kind: implement, load: very heavy'),
      step('id: s2, kind: implement, load: 3'),
      step('id: s3, kind: implement, level: 3'),
    ),
  );
  expect(problems).toBeUndefined();
  expect(steps!.map(({ step: written, level }) => [written.level, level])).toEqual([
    [4, 4],
    [3, 3],
    [3, 3],
  ]);
});

test.each([
  ['load: huge', 'load', 'write load: light, medium, heavy or very heavy'],
  ['level: 5', 'level', 'write load: light, medium, heavy or very heavy'],
  ['load: heavy, level: 3', 'level', 'remove level'],
])('%s is a problem', (written, field, fix) => {
  const { problems } = check(plan(step(`id: s1, kind: implement, ${written}`)));
  expect(problems).toMatchObject([{ step: 's1', field, fix }]);
  expect(problems![0]!.message).toContain('load');
});

test('both keys with a wrong one are told at once, with the rules between fields', () => {
  const { problems } = check(
    plan(step('id: s1, kind: review, load: huge, level: 2, mode: fork, continue: s1')),
  );
  expect(problems!.map(({ field }) => field)).toEqual(
    expect.arrayContaining(['load', 'level', 'mode']),
  );
});

const WRONG: [string, string, string | null, string][] = [
  ['broken YAML', plan(here('  - { id: s1, title: [ }')), null, 'steps'],
  ['steps not a list', '```yaml\nsteps: soon # here\n```\n', null, 'steps'],
  ['no step', '```yaml\nsteps: [] # here\n```\n', null, 'steps'],
  ['a step that is no map', plan(here('  - soon')), '#1', 'step'],
  ['unknown field', plan(here(step('id: s1, kind: implement, after: x'))), 's1', 'after'],
  ['bad id', plan(here(step('id: job, kind: implement'))), 'job', 'id'],
  ['id used twice', plan(s1, here(s1)), 's1', 'id'],
  ['no brief', plan(here('  - { id: s1, title: t, kind: implement }')), 's1', 'brief'],
  [
    'incomplete brief',
    plan('  - id: s1\n    title: t\n    kind: implement\n    brief: { goal: g, done: d } # here'),
    's1',
    'brief.why',
  ],
  ['kind and preset', plan(here(step('id: s1, kind: plan, preset: feature'))), 's1', 'kind'],
  ['neither kind nor preset', plan(here(step('id: s1'))), 's1', 'kind'],
  [
    'mode on a continued step',
    plan(
      step('id: s1, kind: research'),
      here(step('id: s2, kind: implement, continue: s1, mode: cold')),
    ),
    's2',
    'mode',
  ],
  ['unknown level', plan(here(step('id: s1, kind: implement, level: 5'))), 's1', 'level'],
  ['waits for itself', plan(here(step('id: s1, kind: implement, deps: [s1]'))), 's1', 'deps'],
  ['unknown dep', plan(here(step('id: s1, kind: implement, deps: [s9]'))), 's1', 'deps.0'],
  ['unknown target', plan(here(step('id: r1, kind: review, target: s9'))), 'r1', 'target'],
  ['unreadable target', plan(here(step('id: r1, kind: review, target: "a b"'))), 'r1', 'target'],
  ['unknown continue', plan(here(step('id: s1, kind: implement, continue: s9'))), 's1', 'continue'],
  [
    'unknown loop back',
    plan(s1, here(step('id: r1, kind: review, target: s1, loop: { back: s9 }'))),
    'r1',
    'loop.back',
  ],
  [
    'two loops back to one step',
    plan(
      s1,
      step('id: r1, kind: review, target: s1, loop: { back: s1 }'),
      here(step('id: r2, kind: review, target: s1, loop: { back: s1 }')),
    ),
    'r2',
    'loop.back',
  ],
  [
    'no round',
    plan(s1, here(step('id: r1, kind: review, target: s1, loop: { back: s1, rounds: 0 }'))),
    'r1',
    'loop.rounds',
  ],
  [
    'cycle of deps',
    plan(
      step('id: s1, kind: implement, deps: [s2]'),
      here(step('id: s2, kind: implement, deps: [s1]')),
    ),
    's2',
    'deps.0',
  ],
  [
    'a step waiting for the one that loops back to it',
    plan(
      step('id: s1, kind: implement, deps: [r1]'),
      here(
        step('id: r1, kind: review, target: job, loop: { back: s1, exhausted: promote implement }'),
      ),
    ),
    'r1',
    'loop.back',
  ],
  [
    'a loop with no agent to send back to',
    plan(s1, here(step('id: r1, kind: review, target: job, loop: { back: s1 }'))),
    'r1',
    'loop',
  ],
  ['unknown kind', plan(here(step('id: s1, kind: paint'))), 's1', 'kind'],
  ['unknown preset', plan(here(step('id: s1, preset: paint'))), 's1', 'preset'],
  ['review without a target', plan(here(step('id: r1, kind: review'))), 'r1', 'target'],
  [
    'target on a kind that takes none',
    plan(s1, here(step('id: s2, kind: implement, target: s1'))),
    's2',
    'target',
  ],
  [
    'continue to a kind the agent is not promoted to',
    plan(s1, here(step('id: r1, kind: review, target: s1, continue: s1'))),
    'r1',
    'continue',
  ],
  [
    'continue with a kind that is never promoted',
    plan(s1, here(step('id: s2, kind: implement, continue: s1'))),
    's2',
    'continue',
  ],
  [
    'continue on another model',
    plan(
      step('id: s1, kind: research, run: { model: sonnet }'),
      here(step('id: s2, kind: implement, continue: s1, run: { model: opus }')),
    ),
    's2',
    'run.model',
  ],
  [
    'fork on another model',
    plan(here(step('id: s1, kind: implement, mode: fork, run: { model: opus }'))),
    's1',
    'run.model',
  ],
  [
    'unknown model',
    plan(here(step('id: s1, kind: implement, run: claude-code/gpt'))),
    's1',
    'run.model',
  ],
  [
    'unavailable harness',
    plan(here(step('id: s1, kind: implement, run: { harness: grok-build, model: grok-4 }'))),
    's1',
    'run.harness',
  ],
  [
    'exhausted to an unknown kind',
    plan(
      s1,
      here(step('id: r1, kind: review, target: s1, loop: { back: s1, exhausted: promote paint }')),
    ),
    'r1',
    'loop.exhausted',
  ],
  [
    'exhausted to a kind the agent is not promoted to',
    plan(
      s1,
      here(step('id: s2, kind: implement, loop: { back: s1, exhausted: promote research }')),
    ),
    's2',
    'loop.exhausted',
  ],
  [
    'a PR on the main branch',
    plan(here(step('id: s1, kind: implement, deliver: { level: pr, target: main }'))),
    's1',
    'deliver',
  ],
  [
    'own branch beside another step that changes the code',
    plan(s1, here(step('id: s2, kind: implement, deliver: { level: pr, target: own }'))),
    's2',
    'deliver.target',
  ],
];

describe('a wrong plan is refused with its line and what to write', () => {
  test.each(WRONG)('%s', (_, content, subject, field) => {
    const { steps, problems } = check(content);
    expect(steps).toBeUndefined();
    expect(problems).toEqual([
      {
        step: subject,
        field,
        line: marked(content),
        message: expect.any(String),
        fix: expect.any(String),
      },
    ]);
  });
});

test('every error of a plan comes out together, in the order of its lines', () => {
  const content = plan(
    '  - { id: s1, title: t, kind: paint }',
    step('id: s2, kind: implement, deps: [s9], run: { model: gpt }'),
  );
  expect(check(content).problems!.map(({ step: id, field, line }) => [id, field, line])).toEqual([
    ['s1', 'brief', 5],
    ['s1', 'kind', 5],
    ['s2', 'deps.0', 6],
    ['s2', 'run.model', 6],
  ]);
});

test('a line is counted in the whole text, CRLF and an indented fence included', () => {
  const content = '# Plan\r\n\r\n- it:\r\n\r\n  ```yml\r\n  steps:\r\n    - soon\r\n  ```\r\n';
  expect(check(content).problems).toMatchObject([{ line: 7 }]);
});

test('an effort the model does not take is said with its line, and refuses nothing', () => {
  const content = plan(here(step('id: s1, kind: implement, run: { model: haiku, effort: high }')));
  const { steps, problems, warnings } = check(content);
  expect(problems).toBeUndefined();
  expect(steps).toHaveLength(1);
  expect(warnings).toMatchObject([
    { step: 's1', field: 'run.effort', line: marked(content), fix: 'remove effort' },
  ]);
});

test('models that cannot be read are said, and refuse nothing', () => {
  const content = plan(step('id: s1, kind: implement, run: { model: gpt }'));
  const { steps, problems, warnings } = check(content, { models: [] });
  expect(problems).toBeUndefined();
  expect(steps).toHaveLength(1);
  expect(warnings).toMatchObject([{ step: null, line: 4 }]);
});

test('a plan with errors is kept and not approved until they are fixed', () => {
  const { carnet, root } = withSession();
  const { agent } = carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(root, 'ttl.md');
  const written = plan(step('id: s1, kind: implement, deps: [s9]'));
  writeFileSync(reportPath, written);
  carnet.agents.finish(SESSION, 'ttl', { reportPath, hasQuestions: false });
  carnet.plans.save(agent.id, 'agent', written, 0);
  const implement = () =>
    carnet.agents.create(SESSION, {
      name: 'cart',
      task: 't',
      kind: 'implement',
      isolated: join(root, 'wt'),
      attachments: [{ type: 'deliverable', agent: 'ttl', section: 'plan' }],
    });

  expect(implement).toThrow(/not approved[\s\S]*line 5, s1 deps\.0: there is no step s9/);
  expect(carnet.plans.latest(agent.id)).toMatchObject({ content: written });
  expect(carnet.plans.latest(agent.id)!.frozenAt).toBeFalsy();
  expect(carnet.agents.get(SESSION, 'cart')).toBeUndefined();

  carnet.plans.save(agent.id, 'agent', plan(s1), 1);
  implement();
  expect(carnet.plans.latest(agent.id)!.frozenAt).toBeTruthy();
});

// Each breaks `deps` on the line marked `# here`, in a block that is easy to miss.
const BROKEN = `- { id: s1, title: t, kind: implement, deps: [s9], ${BRIEF} } # here`;
const FORMS: [string, string][] = [
  ['an upper-case language', `\`\`\`YAML\nsteps:\n  ${BROKEN}\n\`\`\``],
  ['no language', `\`\`\`\nsteps:\n  ${BROKEN}\n\`\`\``],
  [
    'a fence in a nested list',
    `- a\n  - b\n\n    \`\`\`yaml\n    steps:\n      ${BROKEN}\n    \`\`\``,
  ],
  ['a longer closing fence', `~~~yml\nsteps:\n  ${BROKEN}\n~~~~~`],
  ['a quoted key', `\`\`\`yaml\n"steps":\n  ${BROKEN}\n\`\`\``],
  ['a flow root', `\`\`\`yaml\n{ steps: [\n  ${BROKEN.slice(2)}\n] }\n\`\`\``],
  ['an indented root', `\`\`\`yaml\n  steps:\n    ${BROKEN}\n\`\`\``],
  ['a fence on its list marker', `- \`\`\`yaml\n  steps:\n    ${BROKEN}\n  \`\`\``],
  ['a fence in a quote', `> \`\`\`yaml\n> steps:\n>   ${BROKEN}\n> \`\`\``],
];

test.each(FORMS)('a steps block with %s is read', (_, content) => {
  expect(check(content).problems).toMatchObject([{ field: 'deps.0', line: marked(content) }]);
});

test('a steps block without its closing fence is an error', () => {
  const content = `## Plan\n\n\`\`\`yaml # here\nsteps:\n${s1}\n\nThen ship it.\n`;
  expect(check(content).problems).toMatchObject([{ step: null, line: 3 }]);
});

test('a second steps block is an error', () => {
  const content = `${plan(s1)}\n\`\`\`yaml\nsteps:\n${step('id: s2, kind: implement')}\n\`\`\`\n`;
  expect(check(content).problems).toMatchObject([{ step: null, line: 8 }]);
});

const EXAMPLE =
  '```yaml\nruns:\n  using: composite\nsteps:\n  - uses: actions/checkout@v4\n  - { id: a, run: make }\n```\n';

test("another tool's steps are read as an example, and refuse nothing", () => {
  const alone = check(`## Plan\n\n${EXAMPLE}`);
  expect(alone).toEqual({ warnings: [expect.objectContaining({ line: 3 })] });

  const before = check(`${EXAMPLE}\n${plan(s1)}`);
  expect(before.problems).toBeUndefined();
  expect(before.steps).toHaveLength(1);
  expect(before.warnings).toMatchObject([{ line: 1 }]);
});

test.each([
  ['', 'steps:\n1. do x\n2. do y'],
  ['', 'steps: 3'],
  ['', 'steps: []'],
  ['yaml', 'lr: 1\nsteps: 1000'],
  ['yaml', 'steps: [npm ci, npm test]'],
  ['yaml', 'version: 2\nsteps:\n  - checkout\n  - run: make'],
  ['yaml', 'steps:\n  - wait\n  - command: make'],
  ['yaml', 'image: node\nsteps: [make]'],
])('a `%s` block holding %j is an example', (language, yaml) => {
  expect(check(`\`\`\`${language}\n${yaml}\n\`\`\`\n`)).toEqual({
    warnings: [expect.objectContaining({ line: 1 })],
  });
});

test.each(['steps: []', 'steps:', 'steps: soon', 'steps: 3'])(
  'a yaml block holding %j alone is an error',
  (yaml) => {
    expect(check(`\`\`\`yaml\n${yaml}\n\`\`\`\n`).problems).toMatchObject([{ line: 2 }]);
  },
);

test('a wrong block beside the right one is only warned about', () => {
  const { steps, warnings } = check(`\`\`\`yaml\nsteps: []\n\`\`\`\n${plan(s1)}`);
  expect(steps).toHaveLength(1);
  expect(warnings).toMatchObject([{ line: 1 }]);
});

test('a label used twice does not move an error to the other step', () => {
  const content = plan(s1, step('id: s1, kind: review, deps: [s9]'), step('id: s1, kind: paint'));
  expect(check(content).problems!.map(({ field, line }) => [field, line])).toEqual([
    ['id', 6],
    ['deps.0', 6],
    ['target', 6],
    ['id', 7],
    ['kind', 7],
  ]);
});

test('one bad value hides no other error of its field', () => {
  const run = plan(
    '  - id: s1\n    title: t\n    kind: implement\n    ' +
      BRIEF +
      '\n    run:\n      model: gpt\n      harnes: x',
  );
  expect(check(run).problems).toMatchObject([
    { field: 'run.model', line: 10 },
    { field: 'run.harnes', line: 11 },
  ]);
  const deps = plan(step('id: s1, kind: implement, deps: ["a b", s9]'));
  expect(
    check(deps)
      .problems!.map(({ field }) => field)
      .sort(),
  ).toEqual(['deps.0', 'deps.1']);
});

test("a fork keeping the session's unknown model is warned about, not refused", () => {
  const carnet = withMainModel('claude-fable-4-9');
  const content = plan(step('id: s1, kind: implement, mode: fork'));
  const { problems, warnings } = checkPlan(carnet.carnet, SESSION, content, HOST);
  expect(problems).toBeUndefined();
  expect(warnings).toMatchObject([{ step: 's1', field: 'kind' }]);
});

function withMainModel(model: string) {
  const made = withSession();
  made.carnet.sessions.recordRun(SESSION, { model, effort: 'high' });
  return made;
}

// A plan agent that handed in this report.
function handedIn(report: string) {
  const made = withSession();
  const { agent } = made.carnet.agents.create(SESSION, { name: 'ttl', task: 't', kind: 'plan' });
  const reportPath = join(made.root, 'ttl.md');
  writeFileSync(reportPath, report);
  const { agent: finished } = made.carnet.agents.finishWith(SESSION, 'ttl', { reportPath });
  return { ...made, agent: finished, reportPath, id: agent.id };
}

test("a hand-in is checked by the report's own lines", () => {
  const report = `## Summary\n\nx\n\n## Understanding\n\ny\n\n## Files\n\nz\n\n${plan(
    here(step('id: s1, kind: implement, deps: [s9]')),
  )}\n## Risks\n\n${EXAMPLE}`;
  const { carnet, agent, reportPath, id } = handedIn(report);
  const checked = carnet.plans.checkHandIn(agent, reportPath, HOST)!;
  expect(checked.problems).toMatchObject([{ line: marked(report) }]);
  expect(checked.warnings).toBeUndefined();

  carnet.plans.save(id, 'supervisor', plan(step('id: s1, kind: implement, deps: [s8]')), 1);
  expect(carnet.plans.checkHandIn(agent, reportPath, HOST)).toMatchObject({
    savedVersion: 2,
    problems: [{ line: 5 }],
  });
});

test('approval knows a session that cannot fork, as the plan shown does', () => {
  const content = plan(step('id: s1, kind: implement, mode: fork, run: { model: opus }'));
  const { carnet, root, id } = handedIn(content);
  const host = { ...HOST, forkUnavailable: 'no conversation' };
  expect(carnet.plans.show(SESSION, 'ttl', undefined, host).problems).toBeUndefined();
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'implement',
    isolated: join(root, 'wt'),
    attachments: [{ type: 'deliverable', agent: 'ttl', section: 'plan' }],
    forkUnavailable: host.forkUnavailable,
  });
  expect(carnet.plans.latest(id)!.frozenAt).toBeTruthy();
});

test('each step says what it would run on and how many rounds its loop takes', () => {
  const { steps } = check(GOOD);
  expect(steps![0]).toMatchObject({ abbr: 'im', level: 2, runTag: 'claude·cold·sonnet·medium' });
  expect(steps![3]).toMatchObject({ abbr: 'rv', rounds: 3 });
  expect(steps![0]!.rounds).toBeUndefined();
});

test('a refused block still gives what can be shown of it', () => {
  const { steps, problems, draft } = check(
    plan(
      step('id: s1, kind: implement, level: 3'),
      `  - { id: s2, kind: nope, deps: [s1, s9] }`,
      step('id: job, kind: implement'),
      step('id: s1, kind: review'),
    ),
  );
  expect(steps).toBeUndefined();
  expect(problems!.length).toBeGreaterThan(0);
  expect(draft!.map(({ step: { id, title }, after, level }) => [id, title, after, level])).toEqual([
    ['s1', 't', [], 3],
    ['s2', 's2', ['s1'], undefined],
  ]);
});

test('a step nothing names a model for says it takes the default one', () => {
  const { steps } = check(plan(step('id: s1, kind: implement')));
  expect(steps![0]!.runTag).toBe('claude·cold·default model');
});

test('the steps a refused block cannot show are told apart, with their own errors', () => {
  const content = plan(
    step('id: s1, kind: implement'),
    here(step('id: s1, kind: nope')),
    '  - { kind: implement, title: Nameless, brief: { goal: g, why: w, done: d } }',
  );
  const { draft, undrawn } = check(content);
  expect(draft).toHaveLength(1);
  expect(undrawn).toMatchObject([
    { title: 't', line: marked(content), problems: [{ field: 'id' }, { field: 'kind' }] },
    { title: 'Nameless', problems: [{ field: 'id' }] },
  ]);
});

test('broken YAML gives its problem and nothing to draw', () => {
  const result = check(plan('  - { id: s1, title: [ }'));
  expect(result.problems).toHaveLength(1);
  expect([result.steps, result.draft, result.undrawn]).toEqual([undefined, undefined, undefined]);
});
