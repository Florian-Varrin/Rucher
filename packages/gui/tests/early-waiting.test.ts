// @vitest-environment happy-dom
import {
  type AnswerEffect,
  encodeLine,
  failure,
  type JobStepView,
  memoryTransportPair,
  type PendingItem,
  type PendingOption,
} from '@rucher/protocol';
import { createApp, createSSRApp, nextTick, reactive } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { expect, test, vi } from 'vite-plus/test';
import { createChat } from '../src/chat/store.ts';
import { createEarly, type EarlyState, hasLeft } from '../src/desk/early.ts';
import Permissions from '../src/desk/Permissions.vue';
import { createDesk } from '../src/desk/store.ts';
import ItemDock from '../src/item/ItemDock.vue';
import { createSeries } from '../src/item/store.ts';
import { serveMock } from '../src/mock/server.ts';
import { createJobView } from '../src/modal/job.ts';
import { createPlanView } from '../src/modal/plan.ts';
import PlanGraph from '../src/modal/PlanGraph.vue';
import { createModal } from '../src/modal/store.ts';
import type { Platform } from '../src/platform/index.ts';
import { LONG } from '../../system/tests/patience.ts';

const LEAVES: AnswerEffect = { type: 'leaves' };
const STAYS: AnswerEffect = { type: 'stays' };
const APPLYING: AnswerEffect = { type: 'works', text: 'Applying…' };

const option = (id: string, extra: Partial<PendingOption> = {}): PendingOption => ({
  id,
  label: id,
  recommended: false,
  role: 'act',
  turn: false,
  ask: [],
  effect: LEAVES,
  ...extra,
});

const item = (id: string, extra: Partial<PendingItem> = {}): PendingItem => ({
  id,
  type: 'report',
  author: 'agent',
  agent: 'cart',
  job: null,
  title: `${id} waits`,
  text: id,
  note: null,
  options: [option('go')],
  freeText: 'Say',
  freeTextEffect: LEAVES,
  detail: null,
  at: '2026-12-02T00:00:00.000Z',
  ...extra,
});

function held() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function world(first: PendingItem) {
  const state = reactive<EarlyState>({});
  const listed = [first, item('next')];
  const sent: object[] = [];
  const notices: string[] = [];
  let request = held();
  const early = createEarly({ state, online: () => true, read: () => {} });
  const desk = {
    early,
    state: { early: state, runners: [], snapshot: null },
    request: ((_: string, params: object) => {
      sent.push(params);
      request = held();
      return request.promise;
    }) as never,
    refresh: () => Promise.resolve(),
  };
  const series = createSeries({
    desk,
    chat: { keepUnsent: async () => {} },
    notice: { show: (line) => void notices.push(line) },
    items: () => listed.filter((one) => !hasLeft(state, `s/${one.id}`)),
  });
  series.open('s');
  const read = (): void => {
    early.reading('state')();
    early.reading('sessions')();
  };
  return {
    series,
    desk,
    state,
    listed,
    sent,
    notices,
    read,
    ids: () => listed.filter((one) => !hasLeft(state, `s/${one.id}`)).map((one) => one.id),
    request: () => request,
  };
}

test.each([
  ['a permission', item('a', { type: 'permission', options: [option('go')] })],
  ['a finding', item('a', { type: 'finding' })],
  ['a blocked agent', item('a', { type: 'blocked' })],
  ['a failed turn', item('a', { type: 'failed' })],
  ['a report to close', item('a', { options: [option('go', { role: 'close' })] })],
])('%s leaves at once, and comes back refused', async (_, first) => {
  const { series, state, notices, request, ids } = world(first);
  const replied = series.reply({ option: 'go' });
  expect([series.state.item?.id, ids(), series.state.busy]).toEqual(['next', ['next'], false]);
  request().reject(new Error('it changed'));
  await replied;
  expect([ids(), state['s/a']?.refused, notices]).toEqual([
    ['a', 'next'],
    'it changed',
    ['Not answered, a waits: it changed'],
  ]);
  series.open('s', 'a');
  expect(series.state.error).toBe('it changed');
});

test.each([
  ['an apply', 'apply', APPLYING],
  ['a plan approval', 'plan', { type: 'works', text: 'Starting…' }],
  ['a commit', 'commit', { type: 'works', text: 'Committing…' }],
] as const)('%s stays listed with its words, and the next shows', async (_, type, effect) => {
  const { series, desk, state, sent, request, ids } = world(
    item('a', { type, options: [option('go', { effect })] }),
  );
  const replied = series.reply({ option: 'go' });
  expect([series.state.item?.id, ids(), state['s/a']?.effect]).toEqual([
    'next',
    ['a', 'next'],
    effect,
  ]);

  series.open('s', 'a');
  await series.reply({ option: 'go' });
  expect(sent).toHaveLength(1);
  const element = document.createElement('div');
  const app = createApp(ItemDock, {
    desk,
    chat: createChat(),
    series,
    session: 's',
    item: series.state.item,
  });
  app.mount(element);
  expect(element.querySelector('[data-testid="item-doing"]')?.textContent).toBe(effect.text);
  app.unmount();

  request().reject(new Error('the check failed'));
  await replied;
  expect([state['s/a']?.refused, series.state.error]).toEqual([
    'the check failed',
    'the check failed',
  ]);
});

test('Later goes on at once, its row staying, and says a refusal', async () => {
  const later = option('later', { role: 'later', effect: STAYS });
  const { series, state, notices, request, ids } = world(item('a', { options: [later] }));
  const replied = series.reply({ option: 'later' });
  expect([series.state.item?.id, ids()]).toEqual(['next', ['a', 'next']]);
  series.skip();
  expect(series.state.item?.id).toBe('next');
  request().reject(new Error('no'));
  await replied;
  expect([state['s/a']?.refused, notices]).toEqual(['no', ['Not answered, a waits: no']]);
});

const discussed = item('a', {
  thread: { id: 1, proposal: null },
  freeTextEffect: STAYS,
});

test('a message of a discussion shows as said, and comes back refused', async () => {
  const { series, state, request, read } = world(discussed);
  series.write('a', 'why?');
  const replied = series.reply({ text: 'why?' });
  expect([series.state.item?.id, state['s/a']?.effect, series.textOf('a')]).toEqual([
    'a',
    { type: 'value', value: 'why?' },
    '',
  ]);
  series.write('a', 'and?');
  request().reject(new Error('the agent is gone'));
  await replied;
  expect([series.state.item?.id, series.state.error, series.textOf('a')]).toEqual([
    'a',
    'the agent is gone',
    'why?\n\nand?',
  ]);

  const again = series.reply({ text: series.textOf('a') });
  request().resolve({ next: 'a', thread: 1 });
  await again;
  read();
  await vi.waitFor(() => expect(state).toEqual({}), LONG);
  expect([series.state.item?.id, series.textOf('a'), series.state.error]).toEqual(['a', '', null]);
});

test('opening a discussion waits for the reply', async () => {
  const discuss = option('discuss', { role: 'discuss', effect: STAYS });
  const { series, state, request } = world(item('a', { options: [discuss] }));
  const replied = series.reply({ option: 'discuss' });
  expect([series.state.item?.id, series.state.busy, state]).toEqual(['a', true, {}]);
  request().reject(new Error('no'));
  await replied;
  expect(series.state.error).toBe('no');
});

const snapshot = (pending: PendingItem[]) =>
  ({ workspaces: [{ sessions: [{ id: 's', pending }] }] }) as never;

test.each([
  ['the job window', (desk: never) => createJobView(desk, 's', 1)],
  [
    'the plan graph',
    (desk: never) => createPlanView(desk, createModal(undefined, {}), 's', 'cart'),
  ],
])('a choice of %s shows its effect, then the refusal', async (_, make) => {
  const state: EarlyState = {};
  const early = createEarly({ state, online: () => true, read: () => {} });
  const reply = held();
  const sent: string[] = [];
  const view = make({
    early,
    state: { snapshot: snapshot([item('step:1:a', { options: [option('go')] })]) },
    request: (method: string) => {
      sent.push(method);
      return method === 'pending.reply' ? reply.promise : Promise.reject(new Error('unread'));
    },
  } as never);
  const answered = view.answer('step:1:a', 'go');
  void view.answer('step:1:a', 'go');
  expect([sent, state['s/step:1:a']?.effect]).toEqual([['pending.reply'], LEAVES]);
  reply.reject(new Error('it changed'));
  await answered;
  expect(state['s/step:1:a']?.refused).toBe('it changed');
  expect(
    'replyError' in view.state ? view.state.replyError : (view.state as never)['saveError'],
  ).toBe('it changed');
});

test.each([
  ['leaves', LEAVES, false, ''],
  ['works', APPLYING, true, 'Applying…'],
])('a step whose choice %s offers it as the server will', async (_, effect, offered, words) => {
  const step = {
    step: { id: 'a', title: 'a', kind: 'implement', brief: { goal: 'g', why: 'w', done: 'd' } },
    wave: 1,
    column: 0,
    row: 0,
    after: [],
    state: 'blocked',
    waitsOn: [],
    move: null,
    agent: null,
    round: 0,
    live: {
      text: 'blocked',
      tone: 'yours',
      choices: [{ item: 'step:1:a', option: 'go', label: 'Go' }],
    },
  } as JobStepView;
  const html = await renderToString(
    createSSRApp(PlanGraph, { steps: [step], selected: null, early: () => ({ effect }) }),
  );
  expect(html.includes('data-testid="step-choice-go"')).toBe(offered);
  if (offered) expect(html).toContain('aria-disabled="true"');
  expect(html.includes(words)).toBe(true);
});

// The mock server, one method of which is held to be refused.
function holding(method: string) {
  let refuse: (() => void) | undefined;
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      serveMock(server);
      let listener: (line: string) => void = () => {};
      return Promise.resolve({
        ...client,
        onLine(next) {
          listener = next;
          client.onLine(next);
        },
        send(line) {
          const asked = JSON.parse(line) as { id: number; method: string };
          if (asked.method !== method) return client.send(line);
          refuse = () =>
            listener(encodeLine(failure(asked.id, { code: -32602, message: 'refused here' })));
          return true;
        },
      });
    },
    startServer: () => Promise.resolve(),
    notify: () => {},
  };
  return { platform, refuse: () => refuse!() };
}

test.each([
  ['a permission given', 'permission.cancel', 's/grant:7'],
  ['a launch request', 'launch.dismiss', 's/proposal:7'],
])('cancelling %s hides it at once, and a refusal brings it back', async (_, method, subject) => {
  const { platform, refuse } = holding(method);
  const desk = createDesk(platform);
  await desk.start();
  const gone =
    method === 'permission.cancel' ? desk.cancelPermission('s', 7) : desk.dismissProposal('s', 7);
  expect(hasLeft(desk.state.early, subject)).toBe(true);
  refuse();
  await expect(gone).rejects.toThrow('refused here');
  expect(desk.state.early[subject]).toEqual({ refused: 'refused here' });
  desk.stop();
});

test('a permission on its way is not listed, and says why it is back', async () => {
  const state = reactive<EarlyState>({ 's/grant:1': { effect: LEAVES } });
  const element = document.createElement('div');
  const app = createApp(Permissions, {
    desk: { state: { early: state } },
    session: 's',
    permissions: [{ id: 1, acts: ['commit'], words: 'go' }],
  });
  app.mount(element);
  expect(element.querySelector('[data-testid="permission-1"]')).toBeNull();
  state['s/grant:1'] = { refused: 'no such permission' };
  await nextTick();
  expect(element.querySelector('[data-testid="permission-said"]')?.textContent).toBe(
    'no such permission',
  );
  app.unmount();
});
