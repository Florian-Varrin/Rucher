import { JobStepViewSchema, readSteps, type Step, type StepStatus } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { loopProblems, plannedSteps, type StepRun, stepViews } from '../src/index.ts';

const brief = { goal: 'g', why: 'w', done: 'd' };

function steps(...list: object[]): Step[] {
  const read = readSteps(list.map((step) => ({ title: 't', kind: 'implement', brief, ...step })));
  expect(read.problems).toEqual([]);
  return read.steps;
}

const shape = (list: Step[]) =>
  plannedSteps(list).map((s) => [s.step.id, s.wave, s.column, s.state, s.waitsOn]);

test('waves follow what a step waits for, a targeting step sharing its target', () => {
  expect(
    shape(
      steps(
        { id: 's1' },
        { id: 'r1', kind: 'review', target: 's1' },
        { id: 's2', deps: ['s1'] },
        { id: 'r5', kind: 'review', deps: ['s2'], target: 'job' },
        { id: 'r6', kind: 'review', target: 'main:master..feature' },
        { id: 'fix', continue: 'r5' },
      ),
    ),
  ).toEqual([
    ['s1', 1, 0, 'ready', []],
    ['r1', 1, 1, 'waiting', ['s1']],
    ['s2', 2, 2, 'waiting', ['s1']],
    ['r5', 3, 3, 'waiting', ['s2', 's1', 'r1', 'r6']],
    ['r6', 1, 0, 'ready', []],
    ['fix', 4, 4, 'waiting', ['r5']],
  ]);
});

test('a cycle or an unknown step never hangs or fails a view', () => {
  expect(
    shape(steps({ id: 'a', deps: ['b'] }, { id: 'b', deps: ['a'] }, { id: 'c', deps: ['x'] })).map(
      ([id, , , state]) => [id, state],
    ),
  ).toEqual([
    ['a', 'waiting'],
    ['b', 'waiting'],
    ['c', 'waiting'],
  ]);
});

const loop = steps(
  { id: 's', kind: 'implement' },
  { id: 'r', kind: 'review', target: 's', loop: { back: 's' } },
  { id: 'next', deps: ['s'] },
);

function states(...runs: [StepStatus, string?, boolean?][]) {
  const list: StepRun[] = loop.map((step, i) => {
    const [status, agent, blocked] = runs[i] ?? ['pending'];
    return {
      step,
      status,
      round: 0,
      agent: agent ? { name: step.id, status: agent, blocked: !!blocked } : undefined,
    };
  });
  return stepViews(list).map((s) => [s.state, s.move, s.waitsOn]);
}

test('a step follows its agent, and its loop holds who has handed in', () => {
  expect(states(['running', 'running'])).toEqual([
    ['running', 'agent', []],
    ['waiting', null, ['s']],
    ['waiting', null, ['s']],
  ]);
  expect(states(['running', 'answer'])[0]).toEqual(['running', 'user', []]);
  expect(states(['running', 'apply']).slice(0, 2)).toEqual([
    ['held', null, ['r']],
    ['ready', 'server', []],
  ]);
  expect(states(['handed-in', 'apply'], ['running', 'review']).slice(0, 2)).toEqual([
    ['held', null, ['r']],
    ['handed-in', 'user', []],
  ]);
  expect(states(['handed-in', 'running'], ['handed-in', 'review']).slice(0, 2)).toEqual([
    ['running', 'agent', []],
    ['held', null, ['s']],
  ]);
  expect(states(['handed-in', 'apply'], ['done']).slice(0, 2)).toEqual([
    ['handed-in', 'user', []],
    ['done', null, []],
  ]);
  expect(states(['applied', 'closed'], ['done', 'closed'])[2]).toEqual(['ready', 'server', []]);
});

test('a question asked during a rework is on the step that asks it', () => {
  expect(states(['handed-in', 'answer'], ['handed-in', 'review']).slice(0, 2)).toEqual([
    ['running', 'user', []],
    ['held', null, ['s']],
  ]);
});

function started(list: Step[], ...stored: [StepStatus, string][]) {
  const runs = list.map((step, i): StepRun => {
    const [status, agent] = stored[i] ?? ['pending'];
    return {
      step,
      status,
      round: 0,
      agent: agent ? { name: step.id, status: agent, blocked: false } : undefined,
    };
  });
  return stepViews(runs).map((s) => [s.state, s.wave, s.waitsOn]);
}

test('a step is held until the review that targets it is out, loop or not', () => {
  const list = steps({ id: 's' }, { id: 'r', kind: 'review', target: 's' });
  expect(started(list, ['handed-in', 'apply'])).toEqual([
    ['held', 1, ['r']],
    ['ready', 1, []],
  ]);
  expect(started(list, ['handed-in', 'apply'], ['handed-in', 'review'])[0]![0]).toBe('held');
  expect(started(list, ['handed-in', 'apply'], ['done', 'closed'])[0]![0]).toBe('handed-in');
});

test('a loop starts on the hand-in of its back step, as a target does', () => {
  for (const reader of [{ deps: ['s'] }, {}]) {
    const list = steps(
      { id: 's' },
      { id: 'r', loop: { back: 's' }, ...reader },
      { id: 'next', deps: ['s'] },
    );
    const [s, r] = started(list);
    expect([s![0], r]).toEqual(['ready', ['waiting', 1, ['s']]]);
    expect(started(list, ['handed-in', 'apply']).slice(0, 2)).toEqual([
      ['held', 1, ['r']],
      ['ready', 1, []],
    ]);
  }
});

test('a final review with a loop waits for every step to be applied and holds none', () => {
  for (const deps of [{}, { deps: ['s3'] }]) {
    const list = steps(
      { id: 's1' },
      { id: 's2', deps: ['s1'] },
      { id: 's3', deps: ['s2'] },
      { id: 'f', kind: 'review', target: 'job', loop: { back: 's1' }, ...deps },
    );
    expect(started(list, ['handed-in', 'apply'])).toEqual([
      ['handed-in', 1, []],
      ['waiting', 2, ['s1']],
      ['waiting', 3, ['s2']],
      ['waiting', 4, expect.arrayContaining(['s1', 's2', 's3'])],
    ]);
    const applied: [StepStatus, string] = ['applied', 'closed'];
    expect(started(list, applied, applied, applied)[3]).toEqual(['ready', 4, []]);
    expect(
      started(list, ['running', 'running'], applied, applied, ['handed-in', 'review'])[3],
    ).toEqual(['held', 4, ['s1']]);
    // A rework that handed in is only read once applied.
    expect(
      started(list, ['handed-in', 'apply'], applied, applied, ['handed-in', 'review'])[3],
    ).toEqual(['held', 4, ['s1']]);
  }
});

test('two loops back to one step are refused unless one waits for the other', () => {
  const two = (later: object) =>
    loopProblems(
      steps(
        { id: 's' },
        { id: 'a', kind: 'review', target: 's', loop: { back: 's' } },
        { id: 'b', kind: 'review', target: 's', loop: { back: 's' }, ...later },
      ),
    );
  expect(two({})).toEqual([
    {
      step: 'b',
      field: 'loop.back',
      message:
        'a already loops with s: make b wait for a (deps: [a]) or send it back to another step',
    },
  ]);
  expect(two({ deps: ['a'] })).toEqual([]);
  expect(two({ target: 'job' })).not.toEqual([]);
  expect(two({ target: 'job', deps: ['a'] })).toEqual([]);
});

test('a step is blocked with its agent, or once its agent closed before handing in', () => {
  expect(states(['running', 'running', true])[0]).toEqual(['blocked', 'user', []]);
  expect(states(['running', 'closed'])[0]).toEqual(['blocked', 'user', []]);
  expect(states(['blocked'])[0]).toEqual(['blocked', 'user', []]);
});

test('a refused step says which field and why', () => {
  const problems = (step: object) =>
    readSteps([{ id: 's', title: 't', kind: 'implement', brief, ...step }]).problems.map(
      ({ field, message }) => `${field}: ${message}`,
    );
  expect(problems({ brief: { goal: 'g', done: 'd' } })).toEqual(['brief.why: is required']);
  expect(problems({ agents: 2 })).toEqual(['agents: is not a field']);
  expect(problems({ run: { modl: 'opus' } })).toEqual(['run.modl: is not a field']);
  expect(problems({ run: 'codex/x' })).toEqual([
    'run: run uses a harness: claude-code or grok-build, not codex',
  ]);
  expect(problems({ preset: 'feature' })).toEqual(['kind: give either kind or preset']);
  expect(problems({ continue: 'a', mode: 'fork' })).toEqual([
    'mode: a continued step keeps its agent, so it takes no mode',
  ]);
  expect(problems({ target: 'main:' })).toEqual(['target: a step id, job, or main:<range>']);
  expect(problems({ loop: { back: 'a', exhausted: 'apply' } })).toEqual([
    'loop.exhausted: promote <kind>',
  ]);
  expect(problems({ id: 'job' })).toEqual([
    'id: letters, digits, dashes and underscores; job and main are taken',
  ]);
  const budget = (value: object) => problems({ brief: { ...brief, budget: value } });
  expect(budget({ tokens: '9z' })).toEqual([
    'brief.budget.tokens: a number, or a count like 80k or 2M',
  ]);
  expect(budget({ timeout: 'soon' })).toEqual([
    'brief.budget.timeout: seconds, or a duration like 30m, 4h or 2d',
  ]);
  expect(problems({ deliver: { level: 'x' } })).toEqual([
    'deliver: isolated, apply, commit or pr, alone or as { level, target: main, task or own }',
  ]);
  expect(problems({ deliver: 'worktree' })).toEqual(['deliver: "worktree" is now "isolated"']);
  expect(problems({ run: 'grok-build/grok-4.7' })).toEqual([]);
});

test('a client keeps a view holding fields it does not know', () => {
  const [view] = plannedSteps(
    steps({
      id: 's',
      run: 'claude-code',
      deliver: { level: 'apply' },
      brief: { ...brief, budget: {} },
    }),
  );
  const newer = {
    ...view,
    step: {
      ...view!.step,
      run: { harness: 'claude-code', later: 1 },
      deliver: { level: 'apply', later: 1 },
      brief: { ...brief, budget: { later: 1 }, later: 1 },
    },
  };
  expect(JobStepViewSchema.safeParse(newer).success).toBe(true);
});

const layout = (list: Step[]) =>
  plannedSteps(list).map((s) => [s.step.id, s.column, s.row, s.after]);

test('a plan is laid out left to right, parallel steps below each other', () => {
  const review = (id: string, back: string) => ({
    id,
    kind: 'review',
    target: back,
    loop: { back },
  });
  expect(
    layout(
      steps(
        { id: 's1' },
        review('r1', 's1'),
        { id: 's2' },
        review('r2', 's2'),
        { id: 's4' },
        { id: 'm4', kind: 'research', loop: { back: 's4' } },
        { id: 's3', deps: ['s1', 's2'] },
        review('r3', 's3'),
        { id: 's5', deps: ['s3', 's4'] },
        review('r5', 's5'),
      ),
    ),
  ).toEqual([
    ['s1', 0, 0, []],
    ['r1', 1, 0, ['s1']],
    ['s2', 0, 1, []],
    ['r2', 1, 1, ['s2']],
    ['s4', 0, 2, []],
    ['m4', 1, 2, ['s4']],
    ['s3', 2, 0.5, ['r1', 'r2']],
    ['r3', 3, 0.5, ['s3']],
    ['s5', 4, 0.5, ['r3', 'm4']],
    ['r5', 5, 0.5, ['s5']],
  ]);
});

test('no step sits on the line of an arrow that crosses its column', () => {
  expect(
    layout(
      steps(
        { id: 'a' },
        { id: 'x' },
        { id: 'b1', deps: ['a'] },
        { id: 'b2', deps: ['a'] },
        { id: 'd', deps: ['b1', 'x'] },
      ),
    ),
  ).toEqual([
    ['a', 0, 0, []],
    ['x', 0, 1, []],
    ['b1', 1, 0, ['a']],
    ['b2', 1, 2, ['a']],
    ['d', 2, 0, ['b1', 'x']],
  ]);
});

test('a review of the whole job is reached from its last steps only', () => {
  expect(
    layout(
      steps({ id: 'a' }, { id: 'b', deps: ['a'] }, { id: 'r', kind: 'review', target: 'job' }),
    ),
  ).toEqual([
    ['a', 0, 0, []],
    ['b', 1, 0, ['a']],
    ['r', 2, 0, ['b']],
  ]);
});
