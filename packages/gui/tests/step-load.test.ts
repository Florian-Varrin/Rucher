import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test } from 'vite-plus/test';
import { type JobStepView, type Level, LEVEL_WORDS, LEVELS } from '@rucher/protocol';
import { graphOf } from '../src/modal/graph.ts';
import { fakeEarly } from './fake-early.ts';
import { createPlanView, type Load, type StepFields, type StepLoad } from '../src/modal/plan.ts';
import PlanGraph from '../src/modal/PlanGraph.vue';
import { createModal } from '../src/modal/store.ts';

const LOAD: Load = {
  label: 'Load',
  value: 'medium',
  choices: LEVELS.map((level) => ({
    value: LEVEL_WORDS[level],
    label: `L${level}`,
    explanation: `Explains ${LEVEL_WORDS[level]}.`,
  })),
};
const FIELDS: StepFields = [{ field: 'model', label: 'Model', value: null, choices: [] }];

const view = (id: string, level: Level): JobStepView => ({
  step: { id, title: id, kind: 'implement', brief: { goal: 'g', why: 'w', done: 'd' } },
  wave: 1,
  column: level - 1,
  row: 0,
  after: [],
  state: 'ready',
  waitsOn: [],
  move: null,
  agent: null,
  round: 0,
  level,
});

const render = (props: { level: Level; load?: StepLoad; locked?: string; editable?: boolean }) =>
  renderToString(
    createSSRApp(PlanGraph, {
      steps: [view('s1', props.level)],
      selected: 's1',
      load: props.load,
      locked: props.locked,
      choices: props.editable ? { step: 's1', fields: FIELDS } : null,
    }),
  );

test('a card says only a heavy load, its label every load', () => {
  const { nodes } = graphOf(LEVELS.map((level) => view(`s${level}`, level)));
  expect(nodes.map((node) => node.heavy)).toEqual([null, null, 'heavy', 'very heavy']);
  for (const [index, node] of nodes.entries()) {
    expect(node.label).toContain(`load ${LEVEL_WORDS[LEVELS[index]!]}`);
  }
});

test('a step that can be changed offers four loads, the one it takes pressed and explained', async () => {
  const html = await render({ level: 2, load: { step: 's1', ...LOAD }, editable: true });
  expect(html).toContain('aria-label="Load of s1"');
  expect(html.match(/title="Explains [^"]*"/g)).toHaveLength(4);
  expect(html).toMatch(/aria-pressed="true"[^>]*>(<!--\[-->)?\s*L2/);
  expect(html).toMatch(/explanation"[^>]*>Explains medium\./);
});

test('with no load to show none is pressed, and no blank choice is added', async () => {
  const load = { step: 's1', ...LOAD, value: null };
  const html = await render({ level: 2, load, editable: true });
  const row = html.slice(html.indexOf('data-testid="step-load"'));
  expect(row.match(/<button/g)).toHaveLength(4);
  expect(row).not.toContain('aria-pressed="true"');
});

test('a locked step shows its own load and explanation, with no choice', async () => {
  const load = { step: 's1', ...LOAD };
  const html = await render({ level: 3, load, locked: 'Approved.', editable: true });
  expect(html).toContain('data-testid="step-load-read"');
  expect(html).toContain('L3');
  expect(html).toContain('Explains heavy.');
  expect(html).not.toContain('aria-pressed');
});

test('the load of another step is not shown', async () => {
  const html = await render({ level: 3, load: { step: 's2', ...LOAD }, locked: 'Approved.' });
  expect(html).not.toContain('data-testid="step-load-read"');
});

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  key: () => null,
  length: 0,
};

function desk(stepEdit: { refused?: string } | undefined) {
  const sent: { method: string; params: object }[] = [];
  const request = (async (method: string, params: object) => {
    sent.push({ method, params });
    if (method === 'questions.list') return { questions: [] };
    if (method === 'plan.stepChoices') return { fields: FIELDS, load: LOAD };
    if (method === 'plan.setStep') return { version: 2 };
    const versions = [{ n: 1, author: 'agent', at: '' }];
    return { version: 1, author: 'agent', content: 'text', frozen: false, stepEdit, versions };
  }) as never;
  return { request, sent, early: fakeEarly() };
}

test('a load is written as a word through plan.setStep', async () => {
  const { request, sent } = desk({});
  const plan = createPlanView({ request, early: fakeEarly() }, createModal(storage), 's1', 'cart');
  await plan.load();
  await plan.choose('s1');
  expect(plan.state.load).toEqual({ step: 's1', ...LOAD });
  await plan.setStep('s1', 'load', 'heavy');
  expect(sent.find((one) => one.method === 'plan.setStep')?.params).toMatchObject({
    base: 1,
    field: 'load',
    value: 'heavy',
  });
});

test('an approved or read-only plan reads its loads and offers no change', async () => {
  for (const stepEdit of [{ refused: 'Approved.' }, undefined]) {
    const plan = createPlanView(desk(stepEdit), createModal(storage), 's1', 'cart');
    await plan.load();
    await plan.choose('s1');
    expect(plan.state.load?.step).toBe('s1');
    expect(plan.state.choices).toBeNull();
  }
});

test('an approved step shows the words it carries, with no choice asked', async () => {
  const load = { name: 'Load', label: 'Heavy', explanation: 'Keeps an app open.' };
  const steps = [{ ...view('s1', 3), load }];
  const html = await renderToString(createSSRApp(PlanGraph, { steps, selected: 's1' }));
  expect(html).toContain('data-testid="step-load-read"');
  expect(html).toContain('Keeps an app open.');
});
