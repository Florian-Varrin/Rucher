import { globalConfigPath } from '@rucher/config';
import { type Effort, StepSchema } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { chooseStepRun } from '../src/step-run.ts';
import { SESSION, withSession } from './helpers.ts';

const step = (fields: object) =>
  StepSchema.parse({
    id: 's1',
    title: 'Step',
    brief: { goal: 'g', why: 'w', done: 'd' },
    ...fields,
  });

function configured() {
  const made = withSession();
  const path = globalConfigPath(rucherPaths(made.carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run: { implement: { model: 'opus', effort: 'low' } } }));
  return made.carnet;
}

const host = {
  models: [{ id: 'opus' }],
  efforts: (): Effort[] => ['low', 'high'],
};

test("a step's run is chosen without launching anything", () => {
  const carnet = configured();
  const chosen = chooseStepRun(
    carnet,
    SESSION,
    step({ kind: 'implement', mode: 'cold', run: { effort: 'high' } }),
    host,
  );
  expect(chosen).toMatchObject({
    kind: 'implement',
    mode: 'cold',
    model: 'opus',
    effort: 'high',
    sources: { model: 'run.kinds.implement (global · key)', effort: 'step' },
    issues: [],
  });
  expect(carnet.agents.list(SESSION)).toEqual([]);
});

test('a kind or a preset that does not exist is reported, not thrown', () => {
  const carnet = configured();
  expect(chooseStepRun(carnet, SESSION, step({ preset: 'nope' }), host).issues).toMatchObject([
    { type: 'definition', field: 'preset', source: 'preset nope' },
  ]);
  expect(chooseStepRun(carnet, SESSION, step({ kind: 'nope' }), host).issues).toMatchObject([
    { type: 'definition', field: 'kind', source: 'step' },
  ]);
});

test('a preset step takes its kind and run, and a continued one keeps its agent', () => {
  const carnet = configured();
  expect(chooseStepRun(carnet, SESSION, step({ preset: 'feature' }), host)).toMatchObject({
    kind: 'plan',
    mode: 'fork',
    issues: [],
  });
  const agent = { harness: 'claude-code' as const, model: 'opus' };
  const continued = chooseStepRun(
    carnet,
    SESSION,
    step({ kind: 'implement', continue: 's0', run: { model: 'haiku' } }),
    host,
    agent,
  );
  expect(continued).toMatchObject({
    model: 'opus',
    sources: { harness: "the agent's" },
    issues: [{ type: 'fixed', field: 'model' }],
  });
});

test("a continued step's preset is refused another model, and keeps its effort", () => {
  const carnet = configured();
  const folder = join(rucherPaths(carnet.env).config, 'presets');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'build.md'),
    '---\nkind: implement\nrun: { model: haiku, effort: high }\n---\n',
  );
  const agent = { harness: 'claude-code' as const, model: 'opus' };
  const chosen = chooseStepRun(
    carnet,
    SESSION,
    step({ preset: 'build', continue: 's0' }),
    host,
    agent,
  );
  expect(chosen).toMatchObject({
    model: 'opus',
    effort: 'high',
    sources: { effort: 'preset build (user)' },
    issues: [{ type: 'fixed', field: 'model', source: 'preset build (user)' }],
  });
  expect(chosen.issues[0]!.message).toContain('the preset');
});

test('a preset on a harness that is off is reported, and the harness is kept', () => {
  const carnet = configured();
  writeFileSync(
    globalConfigPath(rucherPaths(carnet.env).config),
    JSON.stringify({ harness: { 'claude-code': { enabled: false } } }),
  );
  const folder = join(rucherPaths(carnet.env).config, 'presets');
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'look.md'),
    '---\nkind: research\nmode: cold\nrun: { harness: claude-code, model: opus }\n---\n',
  );
  const chosen = chooseStepRun(carnet, SESSION, step({ preset: 'look' }), host);
  expect(chosen.harness).toBe('claude-code');
  expect(chosen.issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'unavailable-harness',
        message: expect.stringContaining('claude-code is off in Harnesses'),
      }),
    ]),
  );
});

test('a step on a harness that is off is reported, and the harness is kept', () => {
  const carnet = configured();
  writeFileSync(
    globalConfigPath(rucherPaths(carnet.env).config),
    JSON.stringify({ harness: { 'claude-code': { enabled: false } } }),
  );
  const chosen = chooseStepRun(
    carnet,
    SESSION,
    step({ kind: 'implement', mode: 'cold', run: { harness: 'claude-code' } }),
    host,
  );
  expect(chosen.harness).toBe('claude-code');
  expect(chosen.issues[0]).toMatchObject({
    type: 'unavailable-harness',
    message: expect.stringContaining('claude-code is off in Harnesses'),
  });
});

test("a broken config is reported as the config's, not the step's", () => {
  const carnet = configured();
  writeFileSync(
    globalConfigPath(rucherPaths(carnet.env).config),
    JSON.stringify({ run: { review: { modle: 'opus' } } }),
  );
  expect(
    chooseStepRun(carnet, SESSION, step({ kind: 'implement', mode: 'cold' }), host).issues,
  ).toMatchObject([{ type: 'config', field: 'config', source: 'config' }]);
});

test('a broken config with no last valid copy still chooses a fork or a promotion', () => {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ atonomy: 'auto' }));
  expect(chooseStepRun(carnet, SESSION, step({ kind: 'plan', mode: 'fork' }), host).issues).toEqual(
    [],
  );
  expect(
    chooseStepRun(carnet, SESSION, step({ kind: 'implement', continue: 's0' }), host, {
      harness: 'claude-code',
      model: 'opus',
    }).issues,
  ).toEqual([]);
});
