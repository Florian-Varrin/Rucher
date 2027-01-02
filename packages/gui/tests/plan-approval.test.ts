// @vitest-environment happy-dom
import { createApp, nextTick } from 'vue';
import { afterEach, expect, test } from 'vite-plus/test';
import {
  ERROR_CODES,
  type JobStepView,
  type PendingItem,
  type PendingOption,
  ProtocolError,
} from '@rucher/protocol';
import ItemDock from '../src/item/ItemDock.vue';
import { createModal } from '../src/modal/store.ts';
import { fakeEarly } from './fake-early.ts';

const option = (id: string): PendingOption => ({
  id,
  label: id,
  recommended: id.startsWith('approve'),
  role: 'act',
  turn: false,
  ask: [],
});

const step = (id: string, title: string): JobStepView => ({
  step: { id, title, kind: 'implement', brief: { goal: title, why: 'w', done: 'd' } },
  wave: 1,
  column: 0,
  row: 0,
  after: [],
  state: 'ready',
  waitsOn: [],
  move: null,
  agent: null,
  round: 0,
  abbr: 'im',
  runTag: 'claude·cold·opus·medium',
  level: 2,
});

function item(extra: Partial<PendingItem> = {}): PendingItem {
  return {
    id: 'agent:1',
    type: 'plan',
    author: 'agent',
    agent: 'cart',
    job: { id: 1, title: 'Carts' },
    title: 'cart asks',
    text: 'Approve the plan?',
    note: 'Two steps.',
    options: [option('approve:1')],
    freeText: 'Ask cart for changes',
    detail: { type: 'plan', agent: 'cart' },
    version: 1,
    at: '2026-12-02T00:00:00.000Z',
    ...extra,
  };
}

const storage = {
  data: new Map<string, string>(),
  getItem(key: string) {
    return this.data.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    this.data.set(key, value);
  },
  removeItem(key: string) {
    this.data.delete(key);
  },
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  },
  get length() {
    return this.data.size;
  },
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  storage.data.clear();
});

async function show(
  plan: Record<string, unknown>,
  extra: {
    item?: Partial<PendingItem>;
    modal?: ReturnType<typeof createModal>;
    versions?: Record<number, Record<string, unknown>>;
    write?: () => Promise<unknown>;
    chosen?: () => string | null;
  } = {},
) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const modal = extra.modal ?? createModal(storage);
  const desk = {
    early: fakeEarly(),
    state: { runners: [], snapshot: { harnesses: [] }, connection: 'open' },
    request: (async (method: string, params: Record<string, unknown>) => {
      sent.push({ method, params });
      if (method === 'questions.list') return { questions: [] };
      if (method === 'plan.stepChoices') {
        return {
          fields: [
            {
              field: 'model',
              label: 'Model',
              value: extra.chosen?.() ?? null,
              choices: [
                { value: null, label: 'Default · sonnet' },
                { value: 'opus', label: 'Opus' },
              ],
            },
          ],
        };
      }
      if (method === 'plan.setStep') {
        await extra.write?.();
        return { version: 2 };
      }
      if (method === 'plan.show') {
        const version = params.version as number | undefined;
        if (version !== undefined && extra.versions?.[version]) return extra.versions[version];
        return {
          version: 1,
          author: 'agent',
          content: '## Plan\n',
          frozen: false,
          stepEdit: {},
          versions: [{ n: 1, author: 'agent', at: '' }],
          ...plan,
        };
      }
      throw new Error(method);
    }) as never,
  };
  const replies: unknown[] = [];
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(ItemDock, {
    desk,
    chat: { thread: () => null, open: async () => {}, withdraw: async () => {} },
    series: {
      state: { typed: {}, option: null, busy: false, frozen: null, error: null, armedAt: 0 },
      textOf: () => '',
      position: () => ({ at: 1, of: 1 }),
      leave: () => {},
      reply: async (input: unknown) => void replies.push(input),
    },
    session: 's1',
    item: item(extra.item),
    modal,
  });
  app.mount(host);
  cleanups.push(() => {
    app.unmount();
    host.remove();
  });
  await viWait();
  const find = (testid: string) => host.querySelector(`[data-testid="${testid}"]`);
  return { host, find, sent, modal, replies };
}

function key(target: EventTarget, name: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
}

async function viWait() {
  for (let i = 0; i < 20; i++) {
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('a plan waiting for approval shows its graph on the card', async () => {
  const { host } = await show({ steps: [step('s1', 'Cart store'), step('s2', 'Cart page')] });
  expect(host.querySelector('[data-testid="plan-graph"]')).not.toBeNull();
  expect(host.textContent).toContain('Cart store');
  expect(host.textContent).toContain('G for the graph');
});

test('a plan with no steps block says there is no graph', async () => {
  const { host } = await show({});
  expect(host.querySelector('[data-testid="plan-graph"]')).toBeNull();
  expect(host.querySelector('[data-testid="plan-approval-missing"]')?.textContent).toContain(
    'no steps block',
  );
  expect(host.textContent).not.toContain('G for the graph');
});

test('a refused steps block says there is no graph when nothing can be drawn', async () => {
  const { host } = await show({
    problems: [{ field: 'steps', message: 'unreadable', line: 4 }],
  });
  expect(host.querySelector('[data-testid="plan-approval-missing"]')?.textContent).toContain(
    'refused',
  );
});

test('a refused block still draws the steps that can be shown', async () => {
  const { host } = await show({
    draft: [step('s1', 'Cart store')],
    problems: [{ step: 's2', field: 'id', message: 'missing', line: 8 }],
    undrawn: [{ title: 'Cart page', line: 8, problems: [{ field: 'id', message: 'missing' }] }],
  });
  expect(host.querySelector('[data-testid="plan-graph"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="plan-approval-partial"]')?.textContent).toContain(
    '1 of 2',
  );
});

test('choosing a model on a step writes it through plan.setStep', async () => {
  const { host, sent } = await show({ steps: [step('s1', 'Cart store')] });
  host.querySelector<HTMLElement>('[data-step="s1"]')?.click();
  await viWait();
  const opus = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Opus');
  opus?.click();
  await viWait();
  expect(sent.some((one) => one.method === 'plan.setStep' && one.params.field === 'model')).toBe(
    true,
  );
});

test.each([
  ['before the server had it', false],
  ['after the server had it', true],
])('an approval waiting on a step change says so, cut %s', async (_, had) => {
  let cut = () => {};
  let chosen: string | null = null;
  const { host, find, replies } = await show(
    { steps: [step('s1', 'Cart store')] },
    {
      chosen: () => chosen,
      write: () =>
        new Promise((_, reject) => {
          cut = () => {
            if (had) chosen = 'opus';
            reject(new ProtocolError(ERROR_CODES.SERVER_UNAVAILABLE, 'Connection closed'));
          };
        }),
    },
  );
  host.querySelector<HTMLElement>('[data-step="s1"]')?.click();
  await viWait();
  [...host.querySelectorAll('button')].find((button) => button.textContent === 'Opus')!.click();
  await nextTick();
  key(find('item-dock')!, 'Enter');
  await nextTick();
  expect(find('item-doing')?.textContent).toBe('Saving the step change first…');
  cut();
  await viWait();
  expect(find('item-doing')).toBeNull();
  expect(replies).toEqual(had ? [{ option: 'approve:1' }] : []);
  expect(host.textContent?.includes('the step change was not saved')).toBe(!had);
  expect(host.textContent).not.toContain('Connection closed');
});

test('an unchanged edit left in the modal does not block a step change', async () => {
  const modal = createModal(storage);
  modal.state.edits['s1/cart'] = {
    session: 's1',
    agent: 'cart',
    text: '## Plan\n',
    base: 1,
    original: '## Plan\n',
  };
  const { host, sent } = await show({ steps: [step('s1', 'Cart store')] }, { modal });
  host.querySelector<HTMLElement>('[data-step="s1"]')?.click();
  await viWait();
  const opus = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Opus');
  expect(opus).toBeDefined();
  opus?.click();
  await viWait();
  expect(sent.some((one) => one.method === 'plan.setStep' && one.params.field === 'model')).toBe(
    true,
  );
});

test('Esc from the graph returns to the free answer when that row was selected', async () => {
  const { host } = await show({ steps: [step('s1', 'Cart store')] });
  const dock = host.querySelector<HTMLElement>('[data-testid="item-dock"]')!;
  const free = host.querySelector<HTMLElement>('[data-testid="item-free"]')!;
  free.focus();
  await nextTick();
  key(free, 'g');
  await viWait();
  const stepButton = host.querySelector<HTMLElement>('[data-step="s1"]')!;
  expect(document.activeElement).toBe(stepButton);
  key(stepButton, 'Enter');
  await nextTick();
  key(document.activeElement!, 'Escape');
  await nextTick();
  key(document.activeElement!, 'Escape');
  await nextTick();
  expect(document.activeElement).toBe(free);
  expect(dock.contains(document.activeElement)).toBe(true);
});

test('the card says when the agent handed in without the user edit', async () => {
  const { host } = await show(
    {
      version: 3,
      author: 'agent',
      content: '## Plan\n',
      steps: [step('s1', 'Cart store')],
      versions: [
        { n: 1, author: 'agent', at: '' },
        { n: 2, author: 'supervisor', at: '' },
        { n: 3, author: 'agent', at: '' },
      ],
    },
    {
      versions: {
        1: {
          version: 1,
          author: 'agent',
          content: '## Plan\n',
          frozen: false,
          stepEdit: {},
          versions: [{ n: 1, author: 'agent', at: '' }],
        },
        2: {
          version: 2,
          author: 'supervisor',
          content: '## Plan\nrun: { model: opus }\n',
          frozen: false,
          stepEdit: {},
          versions: [
            { n: 1, author: 'agent', at: '' },
            { n: 2, author: 'supervisor', at: '' },
          ],
        },
      },
    },
  );
  expect(host.querySelector('[data-testid="plan-approval-dropped"]')?.textContent).toContain(
    'handed in without your edit (version 2)',
  );
  expect(host.querySelector('[data-testid="plan-approval-dropped"]')?.textContent).toContain(
    'Ctrl+O to compare',
  );
});

test('the destination shows above the options, its note in view, and only when given', async () => {
  const bare = await show({ steps: [step('m1', 'Store')] });
  expect(bare.find('item-destination')).toBeNull();

  const { find } = await show(
    { steps: [step('m1', 'Store')] },
    {
      item: {
        destination: { label: 'feature/carts', place: 'shop-api', note: 'Checked out elsewhere' },
      },
    },
  );
  const destination = find('item-destination')!;
  expect(destination.textContent).toContain('feature/carts · shop-api');
  expect(destination.textContent).toContain('Checked out elsewhere');
  expect(
    destination.compareDocumentPosition(find('option-approve:1')!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(find('item-dock')!.getAttribute('aria-describedby')).toContain('item-destination');
});

async function approveOverChange(write: () => Promise<unknown>) {
  const shown = await show({ steps: [step('s1', 'Cart store')] }, { write });
  shown.host.querySelector<HTMLElement>('[data-step="s1"]')?.click();
  await viWait();
  [...shown.host.querySelectorAll('button')].find((one) => one.textContent === 'Opus')?.click();
  await viWait();
  shown.find('option-approve:1')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  await viWait();
  return shown;
}

test('approving waits for the step change on its way', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { replies } = await approveOverChange(() => held);
  expect(replies).toEqual([]);
  release();
  await viWait();
  expect(replies).toEqual([{ option: 'approve:1' }]);
});

test('a refused step change is not approved over', async () => {
  let refuse = () => {};
  const held = new Promise<void>((_, reject) => (refuse = () => reject(new Error('Refused'))));
  const { replies, find } = await approveOverChange(() => held);
  refuse();
  await viWait();
  expect(replies).toEqual([]);
  expect(find('plan-approval-error')?.textContent).toContain('Refused');
});
