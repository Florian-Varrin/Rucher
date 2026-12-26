import { globalConfigPath } from '@rucher/config';
import { type Effort, LaunchSuggestResultSchema } from '@rucher/protocol';
import { rucherPaths } from '@rucher/system';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { Carnet } from '../src/index.ts';
import { createAgentText } from '../src/kinds.ts';
import { promoteResultText } from '@rucher/render';
import { SESSION, withSession } from './helpers.ts';

const takes = (model: string): Effort[] => (model === 'haiku' ? [] : ['low', 'high']);

function configured(run: object): Carnet {
  const { carnet } = withSession();
  const path = globalConfigPath(rucherPaths(carnet.env).config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ run }));
  return carnet;
}

const cold = (name: string, kind = 'research') => ({
  name,
  task: 't',
  kind,
  cold: true,
  mission: 'Look.',
});

test("a cold agent runs at the config's effort, shown with its source", () => {
  const carnet = configured({ research: { model: 'opus', effort: 'low' } });
  const result = carnet.agents.create(SESSION, cold('look'));
  expect(result.agent).toMatchObject({ model: 'opus', effort: 'low' });
  expect(createAgentText(carnet, SESSION, result)).toContain(
    'Run: claude-code/opus, effort low\nFrom harness: run.default (default) · model: run.kinds.research (global · key) · effort: run.kinds.research (global · key)',
  );
});

test('an effort the model does not take is refused when said, else set aside and reported', () => {
  const carnet = configured({ effort: 'high', research: 'claude-code/haiku' });
  expect(() =>
    carnet.agents.create(SESSION, { ...cold('said'), effort: 'high', efforts: takes }),
  ).toThrow('haiku does not take effort high: it takes no effort');
  expect(carnet.agents.get(SESSION, 'said')).toBeUndefined();

  const result = carnet.agents.create(SESSION, { ...cold('look'), efforts: takes });
  expect(result.agent.effort).toBeNull();
  expect(createAgentText(carnet, SESSION, result)).toContain(
    'Effort: high (run.effort (global · key)) not passed, haiku does not take it',
  );
});

test('a proposal shows the resolved effort, notes what it cannot check and blocks nothing else', () => {
  const carnet = configured({ effort: 'high', research: 'claude-code/haiku' });
  const suggest = (input: object, models = [{ id: 'haiku', efforts: [] as Effort[] }]) =>
    LaunchSuggestResultSchema.parse(
      carnet.suggestLaunch(
        SESSION,
        { kind: 'research', mode: 'cold', ...input },
        { forkUnavailable: null, efforts: takes, models },
      ),
    );
  expect(suggest({})).toMatchObject({
    effort: null,
    effortSource: null,
    notes: [expect.stringContaining('haiku does not take effort high')],
    models: [{ id: 'haiku', efforts: [] }],
    problems: [],
  });
  expect(suggest({ effort: 'low' }).problems).toEqual([
    'haiku does not take effort low: it takes no effort',
  ]);
  expect(suggest({ model: 'opus' })).toMatchObject({
    effort: 'high',
    effortSource: 'run.effort (global · key)',
    notes: ["opus is not in the account's model list"],
    problems: [],
  });
  expect(suggest({ model: 'opus' }, []).notes).toEqual([
    'The model list could not be read: opus and its effort are not checked',
  ]);
});

test("a chain step's effort reaches its agent, on a spawn and on a promotion", () => {
  const { carnet, root } = withSession();
  carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
  const report = `${root}/report.md`;
  writeFileSync(report, '## Plan\n\n1. Add the table\n');
  carnet.agents.create(SESSION, {
    ...cold('cart', 'research'),
    cold: undefined,
    then: [
      { kind: 'plan', via: 'promote', run: { effort: 'low' } },
      { kind: 'review', via: 'spawn', mode: 'cold', run: { model: 'opus', effort: 'high' } },
    ],
  });
  expect(carnet.agents.require(SESSION, 'cart').effort).toBeNull();
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
  const promoted = carnet.agents.promoteWith(SESSION, 'cart', { kind: 'plan' });
  expect(promoted.agent).toMatchObject({ kind: 'plan', effort: 'low' });
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
  const spawned = carnet.agents.create(SESSION, {
    name: 'cart-check',
    task: 't',
    kind: 'review',
    job: promoted.run!.run.id,
    mission: 'Review.',
    target: 'main',
  });
  expect(spawned.agent).toMatchObject({ kind: 'review', model: 'opus', effort: 'high' });
});

function promoting(server: boolean) {
  const { carnet, root } = withSession();
  if (server) carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
  const report = `${root}/report.md`;
  writeFileSync(report, '## Plan\n\n1. Add the table\n');
  carnet.agents.create(SESSION, {
    name: 'cart',
    task: 't',
    kind: 'research',
    then: [{ kind: 'plan', via: 'promote', run: { effort: 'high' } }],
  });
  carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
  return carnet;
}

test("a promote step's effort the agent's model does not take is set aside and said", () => {
  const carnet = promoting(true);
  carnet.agents.recordRun(carnet.agents.require(SESSION, 'cart').id, { model: 'haiku' });
  const result = carnet.agents.promoteWith(SESSION, 'cart', { kind: 'plan', efforts: takes });
  expect(result.agent.effort).toBeNull();
  expect(carnet.agents.require(SESSION, 'cart').effort).toBeNull();
  expect(promoteResultText(result)).toContain(
    'Effort: high (step) not passed, haiku does not take it',
  );
});

test('a promote step effort that applies is said with its source', () => {
  const carnet = promoting(true);
  const result = carnet.agents.promoteWith(SESSION, 'cart', { kind: 'plan', efforts: takes });
  expect(result.agent.effort).toBe('high');
  expect(promoteResultText(result)).toContain(
    "Run: claude-code, effort high\nFrom harness: the agent's · effort: step",
  );
});

test('the claude-code interface keeps the effort of a fork and says the asked one is not applied', () => {
  const carnet = promoting(false);
  const promoted = carnet.agents.promoteWith(SESSION, 'cart', { kind: 'plan' });
  expect(promoted.agent.effort).toBeNull();
  expect(promoteResultText(promoted)).toContain('Effort: high (step) not applied');

  const forked = carnet.agents.create(SESSION, {
    name: 'look',
    task: 't',
    kind: 'research',
    fork: true,
    effort: 'low',
  });
  expect(forked.agent.effort).toBeNull();
  expect(createAgentText(carnet, SESSION, forked)).toContain('Effort: low (launch) not applied');
});

test('the proposal carries the efforts of the model under any of its names', () => {
  const carnet = configured({});
  const result = carnet.suggestLaunch(
    SESSION,
    { kind: 'research', mode: 'cold', model: 'claude-haiku-4-5' },
    {
      forkUnavailable: null,
      models: [{ id: 'haiku', resolved: 'claude-haiku-4-5', efforts: [] }],
    },
  );
  expect(result.modelEfforts).toEqual([]);
});

test("a promotion matches a step's alias with the agent's model, and says the way out", () => {
  const models = [{ id: 'opus', resolved: 'claude-opus-4-5-20251101' }];
  const made = () => {
    const { carnet, root } = withSession();
    carnet.sessions.setInterface(SESSION, 'rucher', 'claude-code');
    const report = `${root}/report.md`;
    writeFileSync(report, '## Plan\n\n1. Add the table\n');
    const folder = join(rucherPaths(carnet.env).config, 'workflows');
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'pinned.md'),
      '---\nname: pinned\nsteps:\n  - kind: research\n    run: claude-code/opus\n  - kind: plan\n    via: promote\n    run: claude-code/opus\n---\n',
    );
    carnet.sessions.recordRun(SESSION, { model: 'claude-opus-4-5' });
    carnet.agents.create(SESSION, { name: 'cart', task: 't', kind: 'pinned', models });
    carnet.agents.finishWith(SESSION, 'cart', { reportPath: report });
    return carnet;
  };
  expect(made().agents.promoteWith(SESSION, 'cart', { kind: 'plan', models }).agent).toMatchObject({
    kind: 'plan',
    model: 'claude-opus-4-5',
  });
  expect(() => made().agents.promoteWith(SESSION, 'cart', { kind: 'plan' })).toThrow(
    "the account's model list was not read, so opus cannot be compared with claude-opus-4-5: write the full id in the step, or change the step, or start a new agent",
  );
});
