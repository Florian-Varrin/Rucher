import type { Effort, RunPair } from '@rucher/protocol';
import { expect, test } from 'vite-plus/test';
import { chooseRun, type ChooseRunInput, parseConfig } from '../src/index.ts';

const config = {
  global: parseConfig(
    { run: { kinds: { review: { harness: 'claude-code', model: 'haiku', effort: 'low' } } } },
    'test',
  ),
};

const preset = (run: RunPair) => ({
  name: 'careful',
  where: 'user layer',
  run,
  source: () => 'preset careful (user)',
});

// The rucher interface, so two harnesses can be told apart.
const cold = (input: Partial<ChooseRunInput>) =>
  chooseRun({ kind: 'review', context: 'cold', interface: 'rucher', config, ...input });

const CONFIG = 'run.kinds.review (global · key)';

test.each([
  ['harness', 'claude-code', 'grok-build'],
  ['model', 'opus', 'sonnet'],
  ['effort', 'medium', 'max'],
] as const)('each source wins in turn for the %s', (field, value, other) => {
  // The level under test holds `value`, every level under it `other`.
  const pair = (of: string) => ({ [field]: of }) as RunPair;
  const own = field === 'harness' ? 'grok-build' : value;
  const under = field === 'harness' ? 'claude-code' : other;
  expect(cold({ said: pair(own), step: pair(under), preset: preset(pair(under)) })).toMatchObject({
    [field]: own,
    sources: { [field]: 'launch' },
  });
  expect(cold({ step: pair(own), preset: preset(pair(under)) })).toMatchObject({
    [field]: own,
    sources: { [field]: 'step' },
  });
  expect(cold({ preset: preset(pair(own)) })).toMatchObject({
    [field]: own,
    sources: { [field]: 'preset careful (user)' },
  });
  expect(cold({}).sources[field]).toBe(CONFIG);
});

test('a value a level leaves out comes from the next one that sets it', () => {
  expect(
    cold({
      said: { effort: 'max' },
      step: { model: 'opus' },
      preset: preset({ model: 'sonnet', effort: 'medium' }),
    }),
  ).toMatchObject({
    harness: 'claude-code',
    model: 'opus',
    effort: 'max',
    sources: { harness: CONFIG, model: 'step', effort: 'launch' },
  });
  expect(cold({ step: { effort: 'high' }, preset: preset({ model: 'sonnet' }) })).toMatchObject({
    sources: { harness: CONFIG, model: 'preset careful (user)', effort: 'step' },
  });
});

test('the same harness keeps what is below it, another one drops the model and the effort', () => {
  expect(cold({ said: { harness: 'claude-code' } })).toMatchObject({
    model: 'haiku',
    effort: 'low',
    sources: { harness: 'launch', model: CONFIG, effort: CONFIG },
  });
  expect(cold({ preset: preset({ harness: 'claude-code', effort: 'high' }) })).toMatchObject({
    model: 'haiku',
    effort: 'high',
  });
  for (const input of [
    { step: { harness: 'grok-build' as const } },
    { said: { harness: 'grok-build' as const }, preset: preset({ model: 'sonnet' }) },
    { step: { harness: 'grok-build' as const }, preset: preset({ model: 'sonnet' }) },
  ]) {
    const choice = cold(input);
    expect(choice).toMatchObject({ harness: 'grok-build', sources: { model: null, effort: null } });
    expect(choice.model).toBeUndefined();
    expect(choice.effort).toBeUndefined();
  }
  const general = { global: parseConfig({ run: { effort: 'high' } }, 'test') };
  expect(cold({ config: general, step: { harness: 'grok-build' } })).toMatchObject({
    effort: 'high',
    sources: { effort: 'run.effort (global · key)' },
  });
});

test('a model said for a derived kind keeps the harness of the entry it takes', () => {
  const global = parseConfig({ run: { review: 'grok-build/grok-4.7' } }, 'test');
  const derived = { kind: 'security-review', bases: ['review'], config: { global } };
  expect(cold({ ...derived, said: { model: 'x' } })).toMatchObject({
    harness: 'grok-build',
    model: 'x',
    sources: { harness: 'run.kinds.review (global · key)', model: 'launch' },
  });
});

test('what cannot run is reported with its source, never thrown', () => {
  const catalogue = {
    models: [{ id: 'haiku' }],
    efforts: (model: string): Effort[] => (model === 'haiku' ? [] : ['low']),
  };
  const choice = chooseRun({
    kind: 'review',
    context: 'cold',
    interface: 'claude-code',
    step: { harness: 'grok-build', model: 'grok-9', effort: 'max' },
    catalogue,
  });
  expect(choice.issues.map(({ type, source }) => [type, source])).toEqual([
    ['unavailable-harness', 'step'],
    ['untaken-effort', 'step'],
    ['unknown-model', 'step'],
  ]);
  expect(choice.issues[0]!.message).toBe(
    'The step asks grok-build/grok-9 for review: the claude-code interface runs the claude-code harness only; launch with --harness claude-code or change the step',
  );
});

test('a refused harness names only what its level wrote', () => {
  const choice = chooseRun({
    kind: 'review',
    context: 'cold',
    interface: 'claude-code',
    step: { harness: 'grok-build', model: 'grok-4.7' },
    said: { model: 'opus' },
  });
  expect(choice.issues[0]!.message).toMatch(/^The step asks grok-build\/grok-4\.7 for review: /);
});

test("a step's fork names only the session's own run", () => {
  const parent = { harness: 'claude-code' as const, model: 'claude-opus-4-5' };
  const fork = (step: RunPair) =>
    chooseRun({
      kind: 'review',
      context: 'fork',
      interface: 'claude-code',
      parent,
      step,
      catalogue: { models: [{ id: 'opus', resolved: 'claude-opus-4-5-20251101' }] },
    });
  expect(fork({ model: 'opus', effort: 'low' })).toMatchObject({
    model: 'claude-opus-4-5',
    sources: { harness: "the session's", model: 'step', effort: 'step' },
    issues: [],
  });
  expect(fork({ model: 'claude-haiku-4-5' }).issues).toMatchObject([
    { type: 'fixed', field: 'model', source: 'step' },
  ]);
});

test('run.allowed does not change the run a kind takes', () => {
  const withAllowed = {
    global: parseConfig(
      {
        run: {
          default: 'claude-code/opus',
          allowed: ['grok-build/grok-4.7'],
          kinds: { review: { harness: 'claude-code', model: 'haiku', effort: 'low' } },
        },
      },
      'test',
    ),
  };
  expect(cold({ config: withAllowed })).toMatchObject({
    harness: 'claude-code',
    model: 'haiku',
    effort: 'low',
  });
});

test('a model said as harness/model is read as its two parts', () => {
  expect(cold({ said: { model: 'claude-code/opus' } })).toMatchObject({
    harness: 'claude-code',
    model: 'opus',
  });
  const fork = cold({
    context: 'fork',
    parent: { model: 'opus' },
    said: { model: 'claude-code/opus' },
  });
  expect(fork).toMatchObject({ model: 'opus', issues: [] });
});

const off = {
  global: parseConfig({ harness: { 'grok-build': { enabled: false } } }, 'test'),
};

test.each([
  [
    'a default',
    {
      config: {
        ...off,
        global: parseConfig({ harness: { 'claude-code': { enabled: false } } }, 'test'),
      },
    },
  ],
  [
    'a type',
    {
      config: {
        global: parseConfig(
          {
            harness: { 'grok-build': { enabled: false } },
            run: { kinds: { review: { harness: 'grok-build', model: 'grok-4.7' } } },
          },
          'test',
        ),
      },
    },
  ],
  ['a preset', { config: off, preset: preset({ harness: 'grok-build', model: 'grok-4.7' }) }],
  ['a step', { config: off, step: { harness: 'grok-build' as const } }],
] as const)('%s on a harness that is off does not start, and names why', (name, input) => {
  const choice = cold({ ...input, kind: 'review' });
  expect(choice.harness).toBe(name === 'a default' ? 'claude-code' : 'grok-build');
  expect(choice.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'unavailable-harness',
        message: expect.stringMatching(/is off in Harnesses/),
      }),
    ]),
  );
});

test('an off harness with the same catalogue reason is one issue', () => {
  const reason = 'grok-build is off in Harnesses. Choose another one, or turn it on.';
  const choice = cold({
    config: off,
    step: { harness: 'grok-build' },
    catalogue: { unavailable: reason },
  });
  expect(choice.issues).toEqual([
    expect.objectContaining({
      type: 'unavailable-harness',
      reason,
      message: expect.stringContaining(reason),
    }),
  ]);
});
