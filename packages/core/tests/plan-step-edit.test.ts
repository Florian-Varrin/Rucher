import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { globalConfigPath } from '@rucher/config';
import type { ModelInfo } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { describe, expect, test } from 'vite-plus/test';
import { type RunField, runChoices } from '../src/plan-check.ts';
import { editStepRun } from '../src/plan-step-edit.ts';
import type { StepRunHost } from '../src/step-run.ts';
import { SESSION, withSession } from './helpers.ts';

const BEFORE = '## Plan\n\nText: keep  me.\n\n```yaml\n# the steps\nsteps:\n';
const AFTER = '```\n\n## Questions\n\n- none\n';
const plan = (...lines: string[]) => `${BEFORE}${lines.join('\n')}\n${AFTER}`;
const BRIEF = '    brief: { goal: g, why: w, done: d }';
const block = (...lines: string[]) =>
  plan(
    '  - id: s1',
    "    title: 'First'   # kept",
    ...lines,
    BRIEF,
    '  - id: s2',
    '    kind: review',
  );

type Case = [string, string, RunField, string | null, string];

const CASES: Case[] = [
  [
    'no run yet',
    block('    kind: implement   # why'),
    'model',
    'opus',
    block('    kind: implement   # why', '    run: { model: opus }'),
  ],
  [
    'no run yet, only a preset',
    block('    preset: feature'),
    'effort',
    'high',
    block('    preset: feature', '    run: { effort: high }'),
  ],
  [
    'a block map value, its comment kept',
    block('    kind: implement', '    run:', '      model:   sonnet  # cheap'),
    'model',
    'opus',
    block('    kind: implement', '    run:', '      model:   opus  # cheap'),
  ],
  [
    'quotes kept',
    block('    kind: implement', '    run:', '      model: "sonnet"', "      effort: 'low'"),
    'effort',
    'max',
    block('    kind: implement', '    run:', '      model: "sonnet"', "      effort: 'max'"),
  ],
  [
    'a key added to a block map',
    block('    kind: implement', '    run:', '      model: sonnet # c'),
    'effort',
    'low',
    block('    kind: implement', '    run:', '      model: sonnet # c', '      effort: low'),
  ],
  [
    'one key of a block map removed',
    block('    kind: implement', '    run:', '      model: sonnet', '      effort: low'),
    'model',
    null,
    block('    kind: implement', '    run:', '      effort: low'),
  ],
  [
    'the only key of a block map removed with run',
    block('    kind: implement', '    run:', '      model: sonnet'),
    'model',
    null,
    block('    kind: implement'),
  ],
  [
    'a flow run changed',
    block('    kind: implement', '    run: { model: sonnet, effort: low }  # c'),
    'model',
    'opus',
    block('    kind: implement', '    run: { model: opus, effort: low }  # c'),
  ],
  [
    'a key added to a flow run',
    block('    kind: implement', '    run: {model: sonnet}'),
    'harness',
    'claude-code',
    block('    kind: implement', '    run: {model: sonnet, harness: claude-code}'),
  ],
  [
    'the first key of a flow run removed',
    block('    kind: implement', '    run: { model: sonnet, effort: low }'),
    'model',
    null,
    block('    kind: implement', '    run: { effort: low }'),
  ],
  [
    'the last key of a flow run removed',
    block('    kind: implement', '    run: { model: sonnet, effort: low }'),
    'effort',
    null,
    block('    kind: implement', '    run: { model: sonnet }'),
  ],
  [
    'an empty flow run filled',
    block('    kind: implement', '    run: {}'),
    'model',
    'opus',
    block('    kind: implement', '    run: { model: opus }'),
  ],
  [
    'run as a text',
    block('    kind: implement', '    run: claude-code/sonnet # c'),
    'model',
    'opus',
    block('    kind: implement', '    run: claude-code/opus # c'),
  ],
  [
    'an effort on a run written as a text',
    block('    kind: implement', '    run: claude-code/sonnet'),
    'effort',
    'low',
    block('    kind: implement', '    run: { harness: claude-code, model: sonnet, effort: low }'),
  ],
  [
    'a run written as a text removed',
    block('    kind: implement', '    run: claude-code'),
    'harness',
    null,
    block('    kind: implement'),
  ],
  [
    'a model that needs quotes',
    block('    kind: implement'),
    'model',
    'opus[1m]',
    block('    kind: implement', "    run: { model: 'opus[1m]' }"),
  ],
  [
    'a step on one line',
    plan('  - { id: s1, title: t, kind: implement, brief: {goal: g} }  # c', '  - { id: s2 }'),
    'model',
    'opus',
    plan(
      '  - { id: s1, title: t, kind: implement, run: { model: opus }, brief: {goal: g} }  # c',
      '  - { id: s2 }',
    ),
  ],
  [
    'run removed from a step on one line',
    plan('  - { id: s1, kind: implement, run: { model: opus } }'),
    'model',
    null,
    plan('  - { id: s1, kind: implement }'),
  ],
  [
    'run removed from the middle of a step on several lines in braces',
    plan('  - {', '      id: s1,', '      run: { model: opus },', '      kind: implement', '    }'),
    'model',
    null,
    plan('  - {', '      id: s1,', '      kind: implement', '    }'),
  ],
];

describe('one setting of a step is written', () => {
  test.each(CASES)('%s', (_, content, field, value, expected) => {
    expect(editStepRun(content, 's1', field, value)).toBe(expected);
  });

  test.each(CASES)('%s, with Windows line endings', (_, content, field, value, expected) => {
    const crlf = (text: string) => text.replaceAll('\n', '\r\n');
    expect(editStepRun(crlf(content), 's1', field, value)).toBe(crlf(expected));
  });

  test('inside a quote and a list', () => {
    const quote = (run: string[]) =>
      [
        '> - ```yml',
        ...['steps:', '  - id: s1', '    kind: implement', ...run].map((l) => `>   ${l}`),
        '>   ```',
        '',
      ].join('\n');
    expect(editStepRun(quote([]), 's1', 'model', 'opus')).toBe(quote(['    run: { model: opus }']));
    expect(editStepRun(quote(['    run:', '      model: opus']), 's1', 'model', null)).toBe(
      quote([]),
    );
  });

  test('nothing to remove changes nothing', () => {
    const content = block('    kind: implement');
    expect(editStepRun(content, 's1', 'model', null)).toBe(content);
  });
});

const UNSAFE: [string, string, RunField, string | null][] = [
  ['an alias of nothing', block('    kind: implement', '    run: *shared'), 'model', 'opus'],
  [
    'an alias',
    plan('  - { id: s0, run: &r { model: a } }', '  - { id: s1, kind: implement, run: *r }'),
    'model',
    'opus',
  ],
  [
    'an anchored run others reuse',
    plan('  - { id: s1, kind: implement, run: &r { model: a } }', '  - { id: s2, run: *r }'),
    'model',
    'opus',
  ],
  ['a merged step', block('    <<: { run: { model: a } }', '    kind: implement'), 'model', 'b'],
  [
    'a comment on the line to remove',
    block('    kind: implement', '    run:', '      model: a # why'),
    'model',
    null,
  ],
  [
    'a comment under run',
    block('    kind: implement', '    run:', '      # why', '      model: a'),
    'model',
    null,
  ],
  [
    'a comment in an empty run',
    block('    kind: implement', '    run: { # later', '    }'),
    'model',
    'opus',
  ],
  [
    'a value over lines',
    block('    kind: implement', '    run:', '      model: >-', '        a'),
    'model',
    'b',
  ],
  ['run on the line of the dash', plan('  - run: { model: a }', '    id: s1'), 'model', null],
  ['no kind to write after', plan('  - title: t'), 'model', 'a'],
  ['broken YAML', plan('  - { id: s1'), 'model', 'a'],
];

describe('a form that cannot be changed safely is refused', () => {
  test.each(UNSAFE)('%s', (_, content, field, value) => {
    expect(() => editStepRun(content, 's1', field, value)).toThrow(/edit the plan's text/);
  });
});

const MODELS: ModelInfo[] = [
  { id: 'opus', resolved: 'claude-opus-5-6', default: true },
  { id: 'sonnet', resolved: 'claude-sonnet-5-6' },
  { id: 'haiku', resolved: 'claude-haiku-5-5' },
];
const HOST: StepRunHost = {
  models: MODELS,
  efforts: (model) => (model === 'haiku' ? [] : ['low', 'medium', 'high']),
};

describe('the choices of a step', () => {
  const values = (step: string, field: RunField) =>
    runChoices(withSession().carnet, SESSION, plan(step), 's1', HOST)!
      .find((one) => one.field === field)!
      .choices.map(({ value }) => value);

  test('a cold step takes every model of the account, and the efforts of its own', () => {
    const step = '  - { id: s1, kind: implement, mode: cold, run: { model: sonnet } }';
    expect(values(step, 'harness')).toEqual([null, 'claude-code']);
    expect(values(step, 'model')).toEqual([null, 'opus', 'sonnet', 'haiku']);
    expect(values(step, 'effort')).toEqual([null, 'low', 'medium', 'high']);
  });

  test('a model without efforts is offered none', () => {
    const step = '  - { id: s1, kind: implement, mode: cold, run: { model: haiku } }';
    expect(values(step, 'effort')).toEqual([null]);
  });

  test("a fork keeps the session's model", () => {
    const step = '  - { id: s1, kind: implement, mode: fork }';
    expect(values(step, 'model')).toEqual([null]);
  });

  test('a default effort the model does not take is left to the harness', () => {
    const effortOf = (model: string) => {
      const { carnet } = withSession();
      const path = globalConfigPath(rucherPaths(carnet.env).config);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ run: { effort: 'high' } }));
      const content = plan(`  - { id: s1, kind: review, mode: cold, run: { model: ${model} } }`);
      const fields = runChoices(carnet, SESSION, content, 's1', HOST)!;
      return fields.find((one) => one.field === 'effort')!.choices[0]!.run;
    };
    expect(effortOf('sonnet')).toBe('high');
    expect(effortOf('haiku')).toBeUndefined();
  });

  test('a step held to another model than it can run is offered none', () => {
    const content = plan(
      '  - { id: s0, kind: implement }',
      '  - { id: s1, kind: implement, continue: s0, run: { harness: grok-build, model: g4 } }',
    );
    const fields = runChoices(withSession().carnet, SESSION, content, 's1', HOST)!;
    expect(fields.find((one) => one.field === 'model')!.choices).toHaveLength(1);
  });

  test('a step that is not written has none', () => {
    expect(runChoices(withSession().carnet, SESSION, plan(), 's1', HOST)).toBeUndefined();
  });
});
