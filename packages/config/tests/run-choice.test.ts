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

const allowedConfig = {
  global: parseConfig(
    {
      run: {
        default: 'claude-code/opus',
        allowed: ['claude-code/sonnet', 'claude-code/haiku'],
        kinds: { review: { harness: 'claude-code', model: 'opus', effort: 'low' } },
      },
    },
    'test',
  ),
};

test('an empty run.allowed leaves the kind its default', () => {
  const empty = {
    global: parseConfig(
      {
        run: {
          default: 'claude-code/opus',
          allowed: [],
          kinds: { review: { harness: 'claude-code', model: 'haiku', effort: 'low' } },
        },
      },
      'test',
    ),
  };
  expect(cold({ config: empty })).toMatchObject({
    harness: 'claude-code',
    model: 'haiku',
    effort: 'low',
  });
  expect(cold({ config: empty, pick: { model: 'sonnet' } })).toMatchObject({
    model: 'sonnet',
    sources: { model: 'launch' },
  });
});

test('the owner picks in run.allowed when nothing names a run', () => {
  expect(
    cold({ config: allowedConfig, pick: { harness: 'claude-code', model: 'sonnet' } }),
  ).toMatchObject({
    harness: 'claude-code',
    model: 'sonnet',
    sources: { harness: 'the session', model: 'the session' },
  });
  expect(
    cold({
      config: allowedConfig,
      pick: { model: 'haiku' },
      owner: 'orchestrator',
    }),
  ).toMatchObject({
    model: 'haiku',
    sources: { model: 'the orchestrator' },
  });
});

test('a pick outside run.allowed is an issue, and no pick is too', () => {
  expect(cold({ config: allowedConfig, pick: { model: 'opus' } }).issues).toMatchObject([
    {
      type: 'allowed',
      message: 'opus is not in run.allowed: claude-code/sonnet, claude-code/haiku',
    },
  ]);
  expect(cold({ config: allowedConfig }).issues).toMatchObject([
    {
      type: 'allowed',
      message: 'Pick a run from run.allowed for review: claude-code/sonnet, claude-code/haiku',
    },
  ]);
});

test('what the launch, the step or the preset says wins over run.allowed', () => {
  expect(cold({ config: allowedConfig, said: { model: 'opus' } })).toMatchObject({
    model: 'opus',
    sources: { model: 'launch' },
    issues: [],
  });
  expect(cold({ config: allowedConfig, step: { model: 'opus' } })).toMatchObject({
    model: 'opus',
    sources: { model: 'step' },
    issues: [],
  });
  expect(cold({ config: allowedConfig, preset: preset({ model: 'opus' }) })).toMatchObject({
    model: 'opus',
    issues: [],
  });
});

test('a fork keeps its run when run.allowed is set', () => {
  expect(
    cold({
      config: allowedConfig,
      context: 'fork',
      parent: { harness: 'claude-code', model: 'opus' },
    }),
  ).toMatchObject({ model: 'opus', issues: [] });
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

test('a pick said as harness/model is read as its two parts', () => {
  const empty = {
    global: parseConfig({ run: { default: 'claude-code/opus', allowed: [] } }, 'test'),
  };
  expect(cold({ config: empty, pick: { model: 'grok-build/grok-4.7' } })).toMatchObject({
    harness: 'grok-build',
    model: 'grok-4.7',
    sources: { harness: 'launch', model: 'launch' },
  });
  expect(cold({ config: allowedConfig, pick: { model: 'claude-code/sonnet' } })).toMatchObject({
    harness: 'claude-code',
    model: 'sonnet',
    sources: { model: 'the session' },
    issues: [],
  });
});

test('a pick that matches several entries of one harness is accepted', () => {
  const config = {
    global: parseConfig(
      { run: { allowed: [{ harness: 'claude-code' }, 'claude-code/opus'] } },
      'test',
    ),
  };
  expect(cold({ config, pick: { harness: 'claude-code', model: 'opus' } })).toMatchObject({
    harness: 'claude-code',
    model: 'opus',
    issues: [],
  });
});

test('what the launch says wins over a preset when run.allowed is set', () => {
  expect(
    cold({
      config: allowedConfig,
      said: { model: 'opus' },
      preset: preset({ model: 'haiku' }),
    }),
  ).toMatchObject({
    model: 'opus',
    sources: { model: 'launch' },
    issues: [],
  });
});

test('a promotion keeps the agent run when run.allowed is set', () => {
  expect(
    cold({
      config: allowedConfig,
      keep: { harness: 'claude-code', model: 'opus' },
    }),
  ).toMatchObject({
    model: 'opus',
    sources: { model: "the agent's" },
    issues: [],
  });
});
