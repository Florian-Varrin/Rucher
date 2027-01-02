import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test, vi } from 'vite-plus/test';
import { LONG } from '../../system/tests/patience.ts';
import { createPlanView, type StepFields } from '../src/modal/plan.ts';
import { createModal } from '../src/modal/store.ts';
import { fakeEarly } from './fake-early.ts';
import StepRun from '../src/modal/StepRun.vue';

const FIELDS: StepFields = [
  {
    field: 'model',
    label: 'Model',
    value: 'opus',
    choices: [
      { value: null, label: 'Default · sonnet' },
      { value: 'opus', label: 'Opus' },
    ],
  },
  { field: 'effort', label: 'Effort', value: 'max', choices: [{ value: null, label: 'Default' }] },
];

const storage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  key: () => null,
  length: 0,
};

// A plan at `version`, whose step change is refused with `refusal`.
function open(refusal?: Record<string, unknown>) {
  const sent: unknown[] = [];
  let version = 1;
  // Reads of the plan wait on it.
  const gate = { held: Promise.resolve() };
  // Step changes wait on it.
  const writes = { held: Promise.resolve() };
  const desk = {
    early: fakeEarly(),
    request: (async (method: string, params: Record<string, unknown>) => {
      if (method === 'questions.list') return { questions: [] };
      if (method === 'plan.stepChoices') return { fields: FIELDS };
      if (method === 'plan.show') {
        await gate.held;
        return {
          version,
          author: 'agent',
          content: `text ${version}`,
          frozen: false,
          stepEdit: {},
          versions: [{ n: version, author: 'agent', at: '' }],
        };
      }
      sent.push(params);
      if (method === 'plan.setStep') await writes.held;
      if (refusal) {
        version = 2;
        throw Object.assign(new Error('The plan changed'), { data: refusal });
      }
      version += 1;
      return { version };
    }) as never,
  };
  const modal = createModal(storage);
  return { view: createPlanView(desk, modal, 's1', 'cart'), modal, sent, gate, writes };
}

test('each choice is a button, the one the step writes pressed', async () => {
  const html = await renderToString(createSSRApp(StepRun, { title: 'Cache', fields: FIELDS }));
  expect(html).toContain('aria-label="Model of Cache"');
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
  expect(html).toMatch(/aria-pressed="true"[^>]*>(<!--\[-->)?\s*Opus/);
  // A written value the server does not offer.
  expect(html).toMatch(/aria-pressed="true"[^>]*>(<!--\[-->)?\s*max/);
});

test('a refused choice is greyed with why', async () => {
  const fields: StepFields = [
    {
      field: 'harness',
      label: 'Harness',
      value: null,
      choices: [
        { value: null, label: 'Default' },
        { value: 'grok-build', label: 'grok-build', unavailable: 'not connected' },
      ],
    },
  ];
  const html = await renderToString(createSSRApp(StepRun, { title: 'Cache', fields }));
  expect(html).toMatch(/aria-disabled="true"[^>]*title="not connected"/);
  expect(html).toContain('no grok-build: not connected');
});

test('a choice is asked on the version read, and saved as a version', async () => {
  const { view, modal, sent } = open();
  await view.load();
  await view.choose('s1');
  expect(view.state.choices).toEqual({ step: 's1', fields: FIELDS });
  await view.setStep('s1', 'model', null);
  expect(sent).toEqual([
    { session: 's1', agent: 'cart', base: 1, step: 's1', field: 'model', value: null },
  ]);
  expect(modal.state.saved).toEqual({ session: 's1', agent: 'cart', version: 2, base: 1 });
  expect(view.state).toMatchObject({ updated: null, saveError: null });
});

test('over a newer version nothing is written: both texts are shown to choose from', async () => {
  const { view, modal } = open({
    code: 'PLAN_CHANGED',
    version: 2,
    content: 'theirs',
    yours: 'mine',
  });
  await view.load();
  await view.setStep('s1', 'model', 'opus');
  expect(view.edit()).toMatchObject({
    text: 'mine',
    base: 2,
    refused: { version: 2, content: 'theirs' },
  });
  expect(view.state.saveError).toBe('The plan changed');
  expect(modal.state.saved).toBeNull();
});

function hold(gate: { held: Promise<void> }): () => void {
  let release = () => {};
  gate.held = new Promise<void>((resolve) => (release = resolve));
  return release;
}

const values = (view: ReturnType<typeof open>['view']) =>
  view.state.choices?.fields.map((field) => field.value);

test('a choice shows at once, and the next goes on the version it made', async () => {
  const { view, sent, writes } = open();
  await view.load();
  await view.choose('s1');
  const release = hold(writes);
  const first = view.setStep('s1', 'model', null);
  const second = view.setStep('s1', 'effort', 'low');
  expect(values(view)).toEqual([null, 'low']);
  expect(view.state.saving).toBe(false);
  expect(sent).toMatchObject([{ base: 1, field: 'model' }]);
  release();
  await Promise.all([first, second]);
  expect(sent).toMatchObject([{ base: 1 }, { base: 2, field: 'effort' }]);
  expect(view.state.plan?.version).toBe(3);
  await vi.waitFor(() => expect(values(view)).toEqual(['opus', 'max']), LONG);
});

test('after the plan moved, what was shown is given up and the rest is not sent', async () => {
  const { view, sent, writes } = open({
    code: 'PLAN_CHANGED',
    version: 2,
    content: 'theirs',
    yours: 'mine',
  });
  await view.load();
  await view.choose('s1');
  const release = hold(writes);
  const first = view.setStep('s1', 'model', null);
  const second = view.setStep('s1', 'effort', 'low');
  expect(values(view)).toEqual([null, 'low']);
  release();
  await Promise.all([first, second]);
  expect(values(view)).toEqual(['opus', 'max']);
  expect(sent).toHaveLength(1);
  expect(view.edit()).toMatchObject({ text: 'mine', refused: { content: 'theirs' } });
  expect(view.state.saveError).toBe('The plan changed');
});

test('a step is not answered ahead of its change', async () => {
  const { view, sent, writes } = open();
  await view.load();
  const release = hold(writes);
  const change = view.setStep('s1', 'model', null);
  const answered = view.answer('step:1:s1', 'start');
  expect(sent).toHaveLength(1);
  release();
  await Promise.all([change, answered]);
  expect(sent).toMatchObject([{ field: 'model' }, { option: 'start' }]);
});

test('nothing is written behind an unsaved text', async () => {
  const { view, sent } = open();
  await view.load();
  view.start();
  view.write('typed');
  await view.setStep('s1', 'model', 'opus');
  expect(sent).toEqual([]);
});

test('busy choices say so', async () => {
  const props = { title: 'Cache', fields: FIELDS, busy: true };
  const html = await renderToString(createSSRApp(StepRun, props));
  expect(html.match(/aria-disabled="true"/g)).toHaveLength(4);
});

test('a choice of the graph is given the time a commit takes', async () => {
  const request = vi.fn((_method: string, _params: object, _options?: object) =>
    Promise.reject(new Error('gone')),
  );
  const desk = { request: request as never, early: fakeEarly() };
  const view = createPlanView(desk, createModal(storage), 's1', 'cart');
  await view.answer('step:1:s1', 'start');
  expect(request).toHaveBeenCalledWith(
    'pending.reply',
    { session: 's1', item: 'step:1:s1', option: 'start' },
    { timeoutMs: 10 * 60_000 },
  );
});
